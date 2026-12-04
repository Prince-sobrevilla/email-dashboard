<?php

namespace Tests\Concerns;

use App\Services\Google\GoogleOAuthService;
use Illuminate\Support\Facades\Http;

/** Synthetic Google OAuth and Gmail responses. No real Google endpoint is ever reached in tests. */
trait FakesGoogle
{
    protected const CLIENT_ID = 'test-client.apps.googleusercontent.example';

    protected const CLIENT_SECRET = 'test-client-secret-never-real';

    protected ?string $lastNonce = null;

    protected array $lastAuthQuery = [];

    /** What the fake Google answers next: identity, token overrides, Gmail profile response. */
    protected array $google = [];

    protected function configureGoogle(): void
    {
        $this->configureGoogleClient();
        Http::fake(function ($request) {
            $g = $this->google;
            if ($request->url() === GoogleOAuthService::TOKEN_URL) {
                return Http::response(array_filter(($g['token'] ?? []) + [
                    'access_token' => 'ya29.synthetic-access-'.$g['sub'],
                    'refresh_token' => '1//synthetic-refresh-'.$g['sub'],
                    'expires_in' => 3599,
                    'scope' => 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/gmail.readonly',
                    'token_type' => 'Bearer',
                    'id_token' => $this->idToken(($g['claims'] ?? []) + ['sub' => $g['sub'], 'email' => $g['email'], 'nonce' => $this->lastNonce ?? '']),
                ], fn ($v) => $v !== null), $g['tokenStatus'] ?? 200);
            }
            if (str_starts_with($request->url(), 'https://gmail.googleapis.com/gmail/v1/users/me/profile')) {
                return Http::response($g['profile'] ?? ['emailAddress' => $g['email'], 'messagesTotal' => 42, 'threadsTotal' => 30], $g['profileStatus'] ?? 200);
            }

            return Http::response(['error' => 'unexpected request'], 500);
        });
    }

    protected function configureGoogleClient(): void
    {
        config([
            'services.google.client_id' => self::CLIENT_ID,
            'services.google.client_secret' => self::CLIENT_SECRET,
            'services.google.redirect' => 'http://127.0.0.1:8000/oauth/google/callback',
        ]);
        Http::preventStrayRequests();
    }

    /** Builds an unsigned ID token with the given claims over valid defaults. */
    protected function idToken(array $claims = []): string
    {
        $b64 = fn (array $v) => rtrim(strtr(base64_encode(json_encode($v)), '+/', '-_'), '=');

        return $b64(['alg' => 'RS256', 'kid' => 'test']).'.'.$b64($claims + [
            'iss' => 'https://accounts.google.com',
            'aud' => self::CLIENT_ID,
            'email_verified' => true,
            'name' => 'Alex Example',
            'picture' => 'https://lh3.googleusercontent.example/a/alex',
            'iat' => time(),
            'exp' => time() + 3600,
        ]).'.c2lnbmF0dXJl';
    }

    /** Sets the Google identity (and optional overrides) the fake answers with. */
    protected function fakeGoogle(string $sub, string $email, array $overrides = []): void
    {
        $this->google = ['sub' => $sub, 'email' => $email] + $overrides;
    }

    /** Starts authorization for the acting user and returns the state Google would echo back. */
    protected function startAuthorization(?int $reconnectAccountId = null): string
    {
        $url = $reconnectAccountId ? "/email-accounts/{$reconnectAccountId}/reconnect" : '/email-accounts/google';
        $location = $this->post($url)->assertRedirect()->headers->get('Location');
        parse_str((string) parse_url($location, PHP_URL_QUERY), $query);
        $this->lastNonce = $query['nonce'] ?? null;
        $this->lastAuthQuery = $query;

        return $query['state'];
    }

    protected function googleCallback(string $state, array $extra = [])
    {
        return $this->get('/oauth/google/callback?'.http_build_query(['state' => $state, 'code' => '4/synthetic-code'] + $extra));
    }

    /** Start + callback for one Google identity. */
    protected function connectGoogleAccount(string $sub, string $email, ?int $reconnectAccountId = null, array $overrides = [])
    {
        $this->fakeGoogle($sub, $email, $overrides);

        return $this->googleCallback($this->startAuthorization($reconnectAccountId));
    }
}
