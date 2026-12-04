<?php

namespace Tests\Feature;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Services\Google\GoogleOAuthService;
use App\Services\Google\OAuthTokenService;
use App\Services\Mail\GmailProvider;
use GuzzleHttp\Promise\PromiseInterface;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Sleep;
use Tests\Concerns\FakesGoogle;
use Tests\TestCase;

/** Phase 04: access-token reuse, refresh, rotation and failure handling, with synthetic tokens only. */
class OAuthTokenServiceTest extends TestCase
{
    use FakesGoogle, RefreshDatabase;

    private EmailAccount $account;

    private OAuthTokenService $tokens;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureGoogleClient();
        Sleep::fake();
        $this->account = $this->accountWithToken(expiresIn: -60);
        $this->tokens = app(OAuthTokenService::class);
    }

    private function accountWithToken(int $expiresIn, string $suffix = 'a'): EmailAccount
    {
        $account = EmailAccount::factory()->create();
        $account->credential()->create([
            'access_token' => "ya29.old-{$suffix}",
            'refresh_token' => "1//refresh-{$suffix}",
            'expires_at' => now()->addSeconds($expiresIn),
            'scopes' => ['https://www.googleapis.com/auth/gmail.readonly'],
            'token_type' => 'Bearer',
        ]);

        return $account;
    }

    /** @param list<PromiseInterface|\Closure> $responses for the token endpoint, in order */
    private function fakeTokenEndpoint(array $responses): void
    {
        Http::fake([GoogleOAuthService::TOKEN_URL => Http::sequence($responses)]);
    }

    public function test_valid_access_token_is_reused_without_calling_google(): void
    {
        $fresh = $this->accountWithToken(expiresIn: 3000, suffix: 'fresh');
        Http::fake();

        $this->assertSame('ya29.old-fresh', $this->tokens->accessToken($fresh));
        Http::assertNothingSent();
    }

    public function test_expired_token_is_refreshed_and_the_refresh_token_is_preserved(): void
    {
        $this->fakeTokenEndpoint([Http::response(['access_token' => 'ya29.new', 'expires_in' => 3599, 'token_type' => 'Bearer'])]);

        $this->assertSame('ya29.new', $this->tokens->accessToken($this->account));

        $credential = $this->account->credential()->first();
        $this->assertSame('1//refresh-a', $credential->refresh_token);
        $this->assertTrue($credential->expires_at->isAfter(now()->addMinutes(55)));
        Http::assertSent(fn ($r) => $r['grant_type'] === 'refresh_token' && $r['refresh_token'] === '1//refresh-a');
    }

    public function test_token_close_to_expiry_is_refreshed_early(): void
    {
        $soon = $this->accountWithToken(expiresIn: 60, suffix: 'soon');
        $this->fakeTokenEndpoint([Http::response(['access_token' => 'ya29.early', 'expires_in' => 3599])]);

        $this->assertSame('ya29.early', $this->tokens->accessToken($soon));
    }

    public function test_rotated_refresh_token_replaces_the_old_one(): void
    {
        $this->fakeTokenEndpoint([Http::response(['access_token' => 'ya29.new', 'refresh_token' => '1//rotated', 'expires_in' => 3599])]);

        $this->tokens->accessToken($this->account);

        $this->assertSame('1//rotated', $this->account->credential()->first()->refresh_token);
    }

    public function test_revoked_authorization_marks_only_that_account_and_is_not_retried(): void
    {
        $other = $this->accountWithToken(expiresIn: 3000, suffix: 'other');
        $this->fakeTokenEndpoint([Http::response(['error' => 'invalid_grant', 'error_description' => 'Token has been expired or revoked.'], 400)]);

        $this->assertReason('reauth_required', fn () => $this->tokens->accessToken($this->account));
        $this->assertSame('reauth_required', $this->account->fresh()->status);
        $this->assertSame('connected', $other->fresh()->status);

        // A second attempt does not call Google again.
        $this->assertReason('reauth_required', fn () => $this->tokens->accessToken($this->account->fresh()));
        Http::assertSentCount(1);
        $this->assertSame('ya29.old-other', $this->tokens->accessToken($other));
    }

    public function test_refresh_failing_after_a_reconnect_does_not_mark_the_reconnected_account(): void
    {
        Http::fake([GoogleOAuthService::TOKEN_URL => function () {
            // The user reconnects while this refresh is in flight with the old refresh token.
            $this->account->credential()->first()->update(['refresh_token' => '1//from-reconnect']);

            return Http::response(['error' => 'invalid_grant'], 400);
        }]);

        $this->assertReason('temporary', fn () => $this->tokens->accessToken($this->account));
        $this->assertSame('connected', $this->account->fresh()->status);
    }

    public function test_temporary_network_failure_retries_with_a_bound_then_keeps_the_account(): void
    {
        Http::fake([GoogleOAuthService::TOKEN_URL => fn () => throw new ConnectionException('timeout')]);

        $this->assertReason('temporary', fn () => $this->tokens->accessToken($this->account));
        $this->assertSame('connected', $this->account->fresh()->status);
        $this->assertSame('1//refresh-a', $this->account->credential()->first()->refresh_token);
    }

    public function test_rate_limit_is_retried_with_backoff_and_then_succeeds(): void
    {
        $this->fakeTokenEndpoint([
            Http::response(['error' => 'rate_limit'], 429),
            Http::response(['error' => 'backend'], 503),
            Http::response(['access_token' => 'ya29.after-retry', 'expires_in' => 3599]),
        ]);

        $this->assertSame('ya29.after-retry', $this->tokens->accessToken($this->account));
        Http::assertSentCount(3);
        Sleep::assertSleptTimes(2);
    }

    public function test_persistent_rate_limit_gives_up_after_three_attempts(): void
    {
        $this->fakeTokenEndpoint(array_fill(0, 5, Http::response(['error' => 'rate_limit'], 429)));

        $this->assertReason('temporary', fn () => $this->tokens->accessToken($this->account));
        Http::assertSentCount(3);
        $this->assertSame('connected', $this->account->fresh()->status);
    }

    public function test_concurrent_refresh_waits_for_the_lock_and_never_refreshes_twice(): void
    {
        Http::fake();
        $this->tokens->lockWaitSeconds = 0;
        $lock = Cache::lock('oauth-refresh:'.$this->account->id, 30);
        $this->assertTrue($lock->get(), 'another worker holds the refresh lock');

        $this->assertReason('temporary', fn () => $this->tokens->accessToken($this->account));
        Http::assertNothingSent();

        // That worker finishes and stores a new token; the waiting caller then uses it as is.
        $this->account->credential()->first()->update(['access_token' => 'ya29.by-other-worker', 'expires_at' => now()->addHour()]);
        $lock->release();
        $this->assertSame('ya29.by-other-worker', $this->tokens->accessToken($this->account));
        Http::assertNothingSent();
    }

    public function test_missing_refresh_token_requires_reconnection(): void
    {
        $this->account->credential()->first()->forceFill(['refresh_token' => null])->save();
        Http::fake();

        $this->assertReason('reauth_required', fn () => $this->tokens->accessToken($this->account));
        $this->assertSame('reauth_required', $this->account->fresh()->status);
        Http::assertNothingSent();
    }

    public function test_gmail_profile_uses_a_refreshed_token_and_reads_no_content(): void
    {
        Http::fake([
            GoogleOAuthService::TOKEN_URL => Http::response(['access_token' => 'ya29.new', 'expires_in' => 3599]),
            'gmail.googleapis.com/*' => Http::response(['emailAddress' => $this->account->email, 'messagesTotal' => 7, 'threadsTotal' => 5]),
        ]);

        $profile = app(GmailProvider::class)->profile($this->account);

        $this->assertSame(['email' => $this->account->email, 'messagesTotal' => 7, 'threadsTotal' => 5], $profile);
        Http::assertSent(fn ($r) => $r->url() === GmailProvider::API.'users/me/profile' && $r->hasHeader('Authorization', 'Bearer ya29.new'));
    }

    public function test_gmail_401_refreshes_once_then_requires_reconnection(): void
    {
        $fresh = $this->accountWithToken(expiresIn: 3000, suffix: 'f');
        Http::fake([
            GoogleOAuthService::TOKEN_URL => Http::response(['access_token' => 'ya29.retry', 'expires_in' => 3599]),
            'gmail.googleapis.com/*' => Http::response(['error' => ['code' => 401]], 401),
        ]);

        $this->assertReason('reauth_required', fn () => app(GmailProvider::class)->profile($fresh));
        $this->assertSame('reauth_required', $fresh->fresh()->status);
        Http::assertSentCount(3);
    }

    public function test_insufficient_gmail_permission_marks_the_account(): void
    {
        $fresh = $this->accountWithToken(expiresIn: 3000, suffix: 'f');
        Http::fake(['gmail.googleapis.com/*' => Http::response(['error' => ['code' => 403, 'errors' => [['reason' => 'insufficientPermissions']]]], 403)]);

        $this->assertReason('insufficient_scope', fn () => app(GmailProvider::class)->profile($fresh));
        $this->assertSame('reauth_required', $fresh->fresh()->status);
    }

    public function test_check_command_reports_accounts_without_printing_tokens(): void
    {
        $fresh = $this->accountWithToken(expiresIn: 3000, suffix: 'cmd');
        $this->account->delete();
        Http::fake(['gmail.googleapis.com/*' => Http::response(['emailAddress' => $fresh->email, 'messagesTotal' => 3])]);

        $this->artisan('app:check-gmail-accounts')
            ->expectsOutputToContain('OK (3 messages, not downloaded)')
            ->doesntExpectOutputToContain('ya29.old-cmd')
            ->assertSuccessful();
    }

    private function assertReason(string $reason, callable $call): void
    {
        try {
            $call();
            $this->fail("Expected GoogleAuthException({$reason})");
        } catch (GoogleAuthException $e) {
            $this->assertSame($reason, $e->reason);
        }
    }
}
