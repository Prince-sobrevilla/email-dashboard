<?php

namespace App\Services\Google;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Models\User;
use Illuminate\Contracts\Session\Session;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\RequestException;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Http;

/**
 * Google OAuth 2.0 authorization-code flow with PKCE (S256), used only to connect mailboxes, never to
 * sign in to the app. Every attempt is stored in the initiating user's session under a random state:
 * single use, 10-minute lifetime, bound to that user ID, and optionally to one account being reconnected.
 */
class GoogleOAuthService
{
    public const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

    public const TOKEN_URL = 'https://oauth2.googleapis.com/token';

    public const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

    /**
     * Identity plus gmail.modify (D-039): read, organize, drafts and send. modify includes everything readonly
     * allows, so readonly is not requested as well. Never mail.google.com (permanent delete).
     */
    public const SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/gmail.modify'];

    /** Scopes that allow changing mail, drafts and sending. Full access is listed only to recognise it, never requested. */
    public const MODIFY_SCOPES = ['https://www.googleapis.com/auth/gmail.modify', 'https://mail.google.com/'];

    /** Any of these satisfies the Gmail requirement (modify and full access are supersets of readonly). */
    public const GMAIL_SCOPES = [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://mail.google.com/',
    ];

    private const SESSION_KEY = 'google_oauth';

    private const STATE_TTL = 600;

    private const MAX_PENDING = 5;

    public function __construct(private Session $session) {}

    public static function isConfigured(): bool
    {
        $redirect = (string) config('services.google.redirect');

        return filled(config('services.google.client_id'))
            && filled(config('services.google.client_secret'))
            && preg_match('#^https?://#', $redirect) === 1
            && parse_url($redirect, PHP_URL_PATH) === '/oauth/google/callback';
    }

    /** Builds Google's authorization URL and remembers the attempt in the session. */
    public function authorizationUrl(User $user, ?EmailAccount $reconnect = null, bool $upgrade = false): string
    {
        if (! self::isConfigured()) {
            throw new GoogleAuthException('not_configured');
        }

        $state = self::random();
        $verifier = self::random();
        $nonce = self::random();

        $pending = collect($this->session->get(self::SESSION_KEY, []))
            ->filter(fn (array $p) => $p['expires_at'] > now()->getTimestamp())
            ->sortByDesc('expires_at')
            ->take(self::MAX_PENDING - 1)
            ->put($state, [
                'user_id' => $user->id,
                'account_id' => $reconnect?->id,
                'upgrade' => $upgrade && $reconnect !== null,
                'verifier' => $verifier,
                'nonce' => $nonce,
                'expires_at' => now()->getTimestamp() + self::STATE_TTL,
            ]);
        $this->session->put(self::SESSION_KEY, $pending->all());

        return self::AUTH_URL.'?'.http_build_query(array_filter([
            'client_id' => config('services.google.client_id'),
            'redirect_uri' => config('services.google.redirect'),
            'response_type' => 'code',
            'scope' => implode(' ', self::SCOPES),
            'state' => $state,
            'nonce' => $nonce,
            'code_challenge' => self::base64url(hash('sha256', $verifier, true)),
            'code_challenge_method' => 'S256',
            'access_type' => 'offline',
            // consent: always return a refresh token; select_account: never silently reuse the last Google account.
            'prompt' => 'consent select_account',
            'include_granted_scopes' => 'true',
            'login_hint' => $reconnect?->email,
        ]), '', '&', PHP_QUERY_RFC3986);
    }

    /**
     * Validates Google's redirect for the signed-in user and exchanges the code.
     *
     * @param  array<string, mixed>  $query
     * @return array{attempt: array{user_id: int, account_id: ?int, upgrade: bool}, identity: array{sub: string, email: string, name: ?string, picture: ?string}, tokens: array{access_token: string, refresh_token: ?string, expires_in: int, scopes: list<string>, token_type: string}}
     */
    public function handleCallback(User $user, array $query): array
    {
        // The state is consumed first, whatever happens next, so a callback can never be replayed.
        $attempt = $this->pullAttempt($query['state'] ?? null);

        if ($attempt === null || $attempt['user_id'] !== $user->id) {
            throw new GoogleAuthException('state_invalid');
        }
        if (isset($query['error'])) {
            // Cancelling a reconnect or upgrade leaves the stored grant untouched.
            throw new GoogleAuthException('denied', $attempt['account_id'] ? 'Nothing was changed. The account keeps working with its current Google access.' : null);
        }
        if (! is_string($query['code'] ?? null) || $query['code'] === '' || strlen($query['code']) > 2048) {
            throw new GoogleAuthException('exchange_failed');
        }
        if (! self::isConfigured()) {
            throw new GoogleAuthException('not_configured');
        }

        $response = $this->post([
            'grant_type' => 'authorization_code',
            'code' => $query['code'],
            'redirect_uri' => config('services.google.redirect'),
            'code_verifier' => $attempt['verifier'],
        ]);

        if ($response->serverError() || $response->status() === 429) {
            throw new GoogleAuthException('temporary');
        }
        if (! $response->successful() || ! is_string($response->json('access_token'))) {
            throw new GoogleAuthException('exchange_failed', detail: 'http '.$response->status().' '.self::code($response->json('error')));
        }

        $identity = $this->verifyIdToken((string) $response->json('id_token'), $attempt['nonce']);
        $scopes = array_values(array_filter(explode(' ', (string) $response->json('scope'))));

        if (array_intersect(self::GMAIL_SCOPES, $scopes) === []) {
            throw new GoogleAuthException('insufficient_scope', detail: 'granted_scope_count: '.count($scopes));
        }

        return [
            'attempt' => ['user_id' => $attempt['user_id'], 'account_id' => $attempt['account_id'], 'upgrade' => (bool) ($attempt['upgrade'] ?? false)],
            'identity' => $identity,
            'tokens' => [
                'access_token' => $response->json('access_token'),
                'refresh_token' => $response->json('refresh_token'),
                'expires_in' => (int) ($response->json('expires_in') ?? 3600),
                'scopes' => $scopes,
                'token_type' => (string) ($response->json('token_type') ?? 'Bearer'),
            ],
        ];
    }

    /** @return Response */
    public function refresh(string $refreshToken)
    {
        return $this->post(['grant_type' => 'refresh_token', 'refresh_token' => $refreshToken], retry: true);
    }

    /**
     * The ID token arrives directly from Google's token endpoint over TLS, so per OpenID Connect Core
     * 3.1.3.7 the TLS server check stands in for the signature check; the claims are still all verified.
     *
     * @return array{sub: string, email: string, name: ?string, picture: ?string}
     */
    public function verifyIdToken(string $jwt, string $nonce): array
    {
        $parts = explode('.', $jwt);
        $claims = count($parts) === 3 ? json_decode(self::base64urlDecode($parts[1]), true) : null;

        $claims = is_array($claims) ? $claims : [];
        $checks = [
            'format' => $claims !== [],
            'iss' => in_array($claims['iss'] ?? null, self::ISSUERS, true),
            'aud' => ($claims['aud'] ?? null) === config('services.google.client_id'),
            'exp' => is_int($claims['exp'] ?? null) && $claims['exp'] > now()->getTimestamp() - 30,
            'iat' => is_int($claims['iat'] ?? null) && $claims['iat'] < now()->getTimestamp() + 300,
            'nonce' => is_string($claims['nonce'] ?? null) && hash_equals($nonce, $claims['nonce']),
            'sub' => is_string($claims['sub'] ?? null) && preg_match('/^\d{1,64}$/', $claims['sub']) === 1,
            'email' => is_string($claims['email'] ?? null) && filter_var($claims['email'], FILTER_VALIDATE_EMAIL) !== false,
            'email_verified' => ($claims['email_verified'] ?? false) === true,
        ];

        if (in_array(false, $checks, true)) {
            throw new GoogleAuthException('identity_invalid', detail: 'id_token check failed: '.array_search(false, $checks, true));
        }

        return [
            'sub' => $claims['sub'],
            'email' => mb_strtolower($claims['email']),
            'name' => is_string($claims['name'] ?? null) ? mb_substr($claims['name'], 0, 255) : null,
            'picture' => is_string($claims['picture'] ?? null) && str_starts_with($claims['picture'], 'https://') && strlen($claims['picture']) <= 2048
                ? $claims['picture'] : null,
        ];
    }

    /** @return array{user_id: int, account_id: ?int, verifier: string, nonce: string, expires_at: int}|null */
    private function pullAttempt(mixed $state): ?array
    {
        if (! is_string($state) || $state === '') {
            return null;
        }

        $pending = $this->session->get(self::SESSION_KEY, []);
        $attempt = $pending[$state] ?? null;
        unset($pending[$state]);
        $this->session->put(self::SESSION_KEY, $pending);

        return $attempt !== null && $attempt['expires_at'] > now()->getTimestamp() ? $attempt : null;
    }

    /** @param array<string, string> $form */
    private function post(array $form, bool $retry = false)
    {
        try {
            return $this->client($retry)->asForm()->post(self::TOKEN_URL, $form + [
                'client_id' => config('services.google.client_id'),
                'client_secret' => config('services.google.client_secret'),
            ]);
        } catch (ConnectionException) {
            throw new GoogleAuthException('temporary');
        }
    }

    private function client(bool $retry): PendingRequest
    {
        $client = Http::timeout(15)->acceptJson()->withOptions(['allow_redirects' => false]);

        // Bounded retries with backoff, only for network errors, rate limits and Google server errors.
        return $retry
            ? $client->retry(3, fn (int $attempt) => 250 * 2 ** $attempt, fn ($e) => self::isTransient($e), throw: false)
            : $client;
    }

    public static function isTransient(?\Throwable $e): bool
    {
        return $e instanceof ConnectionException
            || ($e instanceof RequestException && ($e->response->status() === 429 || $e->response->serverError()));
    }

    /** Google error names are short identifiers; anything else is reduced to a placeholder. */
    private static function code(mixed $value): string
    {
        return is_string($value) && preg_match('/^[a-z_]{1,64}$/i', $value) ? $value : '-';
    }

    private static function random(): string
    {
        return self::base64url(random_bytes(32));
    }

    private static function base64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private static function base64urlDecode(string $value): string
    {
        return (string) base64_decode(strtr($value, '-_', '+/'), true);
    }
}
