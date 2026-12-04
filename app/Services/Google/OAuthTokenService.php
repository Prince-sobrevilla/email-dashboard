<?php

namespace App\Services\Google;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;

/**
 * Hands out a valid access token for one account, refreshing it shortly before expiry. Refreshes are
 * serialized per account with a cache lock, so concurrent workers never refresh the same account twice.
 * Revoked or invalid grants mark only that account "reauth_required" and are never retried.
 */
class OAuthTokenService
{
    /** Refresh this many seconds before Google's expiry, to cover clock skew and request time. */
    public const EARLY_REFRESH = 120;

    /** Longer than the worst-case refresh (3 attempts x 15 s timeout + backoff), so the lock never lapses mid-refresh. */
    public const LOCK_SECONDS = 60;

    public int $lockWaitSeconds = 10;

    public function __construct(private GoogleOAuthService $oauth) {}

    public function accessToken(EmailAccount $account, bool $forceRefresh = false): string
    {
        if (in_array($account->status, ['reauth_required', 'disconnected'], true)) {
            throw new GoogleAuthException('reauth_required');
        }

        $credential = $account->credential()->first();
        if ($credential === null) {
            $this->markReconnectRequired($account, GoogleAuthException::MESSAGES['reauth_required']);
            throw new GoogleAuthException('reauth_required');
        }
        if (! $forceRefresh && self::fresh($credential)) {
            return $credential->access_token;
        }

        $staleToken = $credential->access_token;

        try {
            return Cache::lock('oauth-refresh:'.$account->id, self::LOCK_SECONDS)->block($this->lockWaitSeconds, function () use ($account, $staleToken) {
                // Another worker may have refreshed while this one waited for the lock.
                $credential = $account->credential()->first();
                if ($credential === null) {
                    // Disconnected or removed while this caller waited.
                    throw new GoogleAuthException('reauth_required');
                }
                if ($credential->access_token !== $staleToken && self::fresh($credential)) {
                    return $credential->access_token;
                }

                return $this->refresh($account, $credential);
            });
        } catch (LockTimeoutException) {
            throw new GoogleAuthException('temporary');
        }
    }

    public function markReconnectRequired(EmailAccount $account, string $message): void
    {
        $account->forceFill(['status' => 'reauth_required', 'status_message' => $message])->save();
    }

    private function refresh(EmailAccount $account, $credential): string
    {
        if (blank($credential->refresh_token)) {
            $this->markReconnectRequired($account, GoogleAuthException::MESSAGES['reauth_required']);
            throw new GoogleAuthException('reauth_required');
        }

        $response = $this->oauth->refresh($credential->refresh_token);
        $error = $response->json('error');

        if ($response->successful() && is_string($response->json('access_token'))) {
            $credential->forceFill(array_filter([
                'access_token' => $response->json('access_token'),
                // Google usually omits refresh_token on refresh: keep the stored one unless it rotated.
                'refresh_token' => $response->json('refresh_token'),
                'expires_at' => now()->addSeconds((int) ($response->json('expires_in') ?? 3600)),
                'scopes' => $response->json('scope') ? array_values(array_filter(explode(' ', $response->json('scope')))) : null,
                'token_type' => $response->json('token_type'),
            ], fn ($v) => $v !== null))->save();

            return $credential->access_token;
        }

        if ($error === 'invalid_grant' && $this->replacedSince($account, $credential->refresh_token)) {
            // The user reconnected while this refresh ran: the new grant is fine, so leave the account as it is.
            throw new GoogleAuthException('temporary');
        }
        if ($error === 'invalid_grant') {
            // Revoked by the user, expired (7 days in Google "Testing" mode), or password changed.
            $this->markReconnectRequired($account, GoogleAuthException::MESSAGES['reauth_required']);
            throw new GoogleAuthException('reauth_required');
        }
        if (in_array($error, ['invalid_client', 'unauthorized_client'], true)) {
            throw new GoogleAuthException('not_configured', 'Google rejected this app\'s OAuth client. Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
        }

        // Rate limits and server errors already had bounded retries; leave the account as it is.
        throw new GoogleAuthException('temporary');
    }

    private function replacedSince(EmailAccount $account, string $usedRefreshToken): bool
    {
        $current = $account->credential()->first();

        return $current === null || $current->refresh_token !== $usedRefreshToken;
    }

    private static function fresh($credential): bool
    {
        return $credential->expires_at !== null && $credential->expires_at->isAfter(now()->addSeconds(self::EARLY_REFRESH));
    }
}
