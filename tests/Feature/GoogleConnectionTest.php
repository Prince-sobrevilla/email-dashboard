<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\EmailMessage;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Http;
use Inertia\Testing\AssertableInertia;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Concerns\FakesGoogle;
use Tests\TestCase;

/** Phase 04: Gmail connection through Google OAuth, entirely against synthetic Google responses. */
class GoogleConnectionTest extends TestCase
{
    use FakesGoogle, RefreshDatabase;

    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureGoogle();
        $this->user = User::factory()->create();
        $this->actingAs($this->user);
    }

    private function oauthFlash(): array
    {
        return session('oauth') ?? [];
    }

    // ---- Authorization ------------------------------------------------------------------------

    public function test_authenticated_user_starts_authorization_with_state_pkce_and_minimal_scopes(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $this->startAuthorization();
        $q = $this->lastAuthQuery;

        $this->assertSame(self::CLIENT_ID, $q['client_id']);
        $this->assertSame('http://127.0.0.1:8000/oauth/google/callback', $q['redirect_uri']);
        $this->assertSame('code', $q['response_type']);
        $this->assertSame('S256', $q['code_challenge_method']);
        $this->assertSame(43, strlen($q['code_challenge']));
        $this->assertGreaterThanOrEqual(43, strlen($q['state']));
        $this->assertSame('offline', $q['access_type']);
        $this->assertSame('consent select_account', $q['prompt']);
        $this->assertSame('openid email profile https://www.googleapis.com/auth/gmail.modify', $q['scope']);
        $this->assertArrayNotHasKey('client_secret', $q);
        Http::assertNothingSent();
    }

    public function test_inertia_request_gets_an_external_redirect(): void
    {
        $this->withHeaders(['X-Inertia' => 'true'])->post('/email-accounts/google')
            ->assertStatus(409)->assertHeader('X-Inertia-Location');
    }

    public function test_guest_cannot_start_authorization_or_use_the_callback(): void
    {
        auth()->logout();
        $this->post('/email-accounts/google')->assertRedirect('/login');
        $this->get('/oauth/google/callback?state=x&code=y')->assertRedirect('/login');
    }

    public function test_valid_callback_connects_the_first_account_as_default(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example')
            ->assertRedirect('/dashboard')
            ->assertHeader('Referrer-Policy', 'no-referrer');

        $account = $this->user->emailAccounts()->sole();
        $this->assertSame(['gmail', '111', 'alex@gmail.example', 'Alex Example', 'connected', true],
            [$account->provider, $account->provider_account_id, $account->email, $account->display_name, $account->status, $account->is_default]);
        $this->assertNull($account->last_synced_at);
        $this->assertSame('connected', $this->oauthFlash()['status']);
        $this->assertSame((string) $account->id, $this->oauthFlash()['accountId']);

        $credential = $account->credential;
        $this->assertSame('ya29.synthetic-access-111', $credential->access_token);
        $this->assertSame('1//synthetic-refresh-111', $credential->refresh_token);
        $this->assertContains('https://www.googleapis.com/auth/gmail.readonly', $credential->scopes);
        $this->assertTrue($credential->expires_at->between(now()->addMinutes(58), now()->addMinutes(61)));

        // Persists for the next page load and only the explicit client shape is shared.
        $this->get('/dashboard')->assertInertia(fn (AssertableInertia $p) => $p
            ->where('mailbox.accounts.0.email', 'alex@gmail.example')
            ->where('mailbox.accounts.0.status', 'connected')
            ->where('mailbox.accounts.0.lastSyncedAt', null)
            ->where('mailbox.googleConfigured', true));
    }

    public function test_invalid_state_is_rejected_and_nothing_is_stored(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $this->startAuthorization();
        $this->googleCallback('forged-state')->assertRedirect('/dashboard');

        $this->assertSame('state_invalid', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
        Http::assertNothingSent();
    }

    public function test_expired_state_is_rejected(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $state = $this->startAuthorization();
        $this->travel(11)->minutes();
        $this->googleCallback($state);

        $this->assertSame('state_invalid', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_replayed_callback_is_rejected(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $state = $this->startAuthorization();
        $this->googleCallback($state);
        $this->assertSame('connected', $this->oauthFlash()['status']);

        $this->googleCallback($state);
        $this->assertSame('state_invalid', $this->oauthFlash()['reason']);
        Http::assertSentCount(2); // one token exchange + one profile check, from the first callback only
    }

    public function test_authorization_denied_by_the_user(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $state = $this->startAuthorization();
        $this->get('/oauth/google/callback?'.http_build_query(['state' => $state, 'error' => 'access_denied']));

        $this->assertSame('denied', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
        Http::assertNothingSent();
    }

    public function test_invalid_authorization_code(): void
    {
        $this->connectGoogleAccount('1', 'a@gmail.example', overrides: ['tokenStatus' => 400, 'token' => ['error' => 'invalid_grant', 'access_token' => null]]);

        $this->assertSame('exchange_failed', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_missing_credentials_show_a_configuration_message_instead_of_crashing(): void
    {
        config(['services.google.client_secret' => null]);

        $this->from('/dashboard')->post('/email-accounts/google')->assertRedirect('/dashboard');
        $this->assertSame('not_configured', $this->oauthFlash()['reason']);
        $this->get('/dashboard')->assertInertia(fn (AssertableInertia $p) => $p->where('mailbox.googleConfigured', false));
    }

    /** @return array<string, array{0: array}> */
    public static function badIdentities(): array
    {
        return [
            'wrong audience' => [['aud' => 'someone-else.apps.googleusercontent.example']],
            'wrong issuer' => [['iss' => 'https://evil.example']],
            'expired' => [['exp' => time() - 600]],
            'wrong nonce' => [['nonce' => 'not-the-nonce']],
            'unverified email' => [['email_verified' => false]],
        ];
    }

    #[DataProvider('badIdentities')]
    public function test_invalid_google_identity_is_rejected(array $claims): void
    {
        $this->connectGoogleAccount('1', 'a@gmail.example', overrides: ['claims' => $claims]);

        $this->assertSame('identity_invalid', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_failures_log_a_safe_reason_code_only(): void
    {
        $logged = [];
        Event::listen(MessageLogged::class, function (MessageLogged $e) use (&$logged) {
            $logged[] = $e->context;
        });

        $this->connectGoogleAccount('1', 'a@gmail.example', overrides: ['claims' => ['aud' => 'other.apps.googleusercontent.example']]);
        $this->connectGoogleAccount('2', 'b@gmail.example', overrides: ['profileStatus' => 403, 'profile' => ['error' => [
            'code' => 403, 'status' => 'PERMISSION_DENIED', 'message' => 'Consumer projects/123 has been suspended.',
            'errors' => [['domain' => 'global', 'reason' => 'forbidden']], 'details' => [['reason' => 'CONSUMER_SUSPENDED']],
        ]]]);

        $this->assertSame(['identity_invalid', 'id_token check failed: aud'], [$logged[0]['reason'], $logged[0]['detail']]);
        $this->assertSame('gmail http 403 PERMISSION_DENIED global forbidden CONSUMER_SUSPENDED', $logged[1]['detail']);
        $this->assertStringNotContainsString('@', json_encode($logged));
    }

    public function test_gmail_profile_for_a_different_mailbox_is_rejected(): void
    {
        $this->connectGoogleAccount('1', 'a@gmail.example', overrides: ['profile' => ['emailAddress' => 'other@gmail.example']]);

        $this->assertSame('identity_invalid', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_googlemail_and_gmail_addresses_count_as_the_same_mailbox(): void
    {
        $this->connectGoogleAccount('1', 'alex@gmail.example.com', overrides: ['profile' => ['emailAddress' => 'Alex@gmail.example.com']]);
        $this->assertSame('connected', $this->oauthFlash()['status']);

        $this->connectGoogleAccount('2', 'sam@gmail.com', overrides: ['profile' => ['emailAddress' => 'sam@googlemail.com']]);
        $this->assertSame('connected', $this->oauthFlash()['status']);
        $this->assertSame(2, EmailAccount::count());
    }

    public function test_missing_gmail_permission_is_reported_and_nothing_is_stored(): void
    {
        $this->connectGoogleAccount('1', 'a@gmail.example', overrides: ['token' => ['scope' => 'openid https://www.googleapis.com/auth/userinfo.email']]);

        $this->assertSame('insufficient_scope', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_untrusted_scope_values_do_not_reach_failure_logs(): void
    {
        $logged = [];
        Event::listen(MessageLogged::class, function (MessageLogged $event) use (&$logged) {
            $logged[] = $event->message.json_encode($event->context);
        });
        $this->connectGoogleAccount('1', 'synthetic@gmail.example', overrides: ['token' => ['scope' => 'openid ya29.synthetic-private-scope-value']]);
        $this->assertSame('insufficient_scope', $this->oauthFlash()['reason']);
        $this->assertStringNotContainsString('synthetic-private-scope-value', implode('', $logged));
        $this->assertStringContainsString('granted_scope_count: 2', implode('', $logged));
    }

    public function test_gmail_unavailable_for_the_account_is_reported(): void
    {
        $this->connectGoogleAccount('1', 'a@gmail.example', overrides: ['profileStatus' => 400, 'profile' => ['error' => ['code' => 400, 'errors' => [['reason' => 'failedPrecondition']]]]]);

        $this->assertSame('gmail_unavailable', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_callback_from_a_different_app_user_session_is_rejected(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $state = $this->startAuthorization();

        $other = User::factory()->create();
        $this->actingAs($other)->googleCallback($state);

        $this->assertSame('state_invalid', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_signing_out_during_authorization_invalidates_it(): void
    {
        $this->fakeGoogle('1', 'a@gmail.example');
        $state = $this->startAuthorization();
        $this->post('/logout');

        $this->actingAs($this->user)->googleCallback($state);
        $this->assertSame('state_invalid', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    public function test_callback_ignores_redirect_and_owner_parameters(): void
    {
        $other = User::factory()->create();
        $this->fakeGoogle('1', 'a@gmail.example');
        $state = $this->startAuthorization();

        $this->googleCallback($state, ['redirect' => 'https://evil.example', 'user_id' => $other->id])->assertRedirect('/dashboard');
        $this->assertSame(1, $this->user->emailAccounts()->count());
        $this->assertSame(0, $other->emailAccounts()->count());
    }

    public function test_starting_authorization_is_rate_limited(): void
    {
        foreach (range(1, 10) as $i) {
            $this->post('/email-accounts/google')->assertRedirect();
        }
        $this->post('/email-accounts/google')->assertStatus(429);
    }

    // ---- Account management -------------------------------------------------------------------

    public function test_multiple_accounts_connect_without_touching_each_other(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $this->connectGoogleAccount('222', 'alex@workspace.example', overrides: ['claims' => ['hd' => 'workspace.example', 'name' => 'Alex at Work']]);

        [$first, $second] = $this->user->emailAccounts()->get();
        $this->assertSame(['111', '222'], [$first->provider_account_id, $second->provider_account_id]);
        $this->assertSame([0, 1], [$first->position, $second->position]);
        $this->assertSame([true, false], [$first->is_default, $second->is_default]);
        $this->assertNotSame($first->color, $second->color);
        $this->assertSame('ya29.synthetic-access-111', $first->credential->access_token);
        $this->assertSame('1//synthetic-refresh-111', $first->credential->refresh_token);
        $this->assertSame('ya29.synthetic-access-222', $second->credential->access_token);
    }

    public function test_connecting_the_same_google_account_again_does_not_duplicate_it(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $account = $this->user->emailAccounts()->sole();
        $account->update(['nickname' => 'Personal', 'color' => 'teal']);

        // Same Google identity (even with a changed address) is the same account.
        $this->connectGoogleAccount('111', 'alex.new@gmail.example', overrides: ['token' => ['refresh_token' => null]]);

        $account = $this->user->emailAccounts()->sole();
        $this->assertSame('already_connected', $this->oauthFlash()['status']);
        $this->assertSame(['Personal', 'teal', 'alex.new@gmail.example'], [$account->nickname, $account->color, $account->email]);
        $this->assertSame('1//synthetic-refresh-111', $account->credential->refresh_token);
    }

    public function test_two_app_users_may_connect_the_same_google_account_independently(): void
    {
        $this->connectGoogleAccount('111', 'shared@gmail.example');
        $other = User::factory()->create();
        $this->actingAs($other);
        $this->connectGoogleAccount('111', 'shared@gmail.example');

        $this->assertSame(2, EmailAccount::where('provider_account_id', '111')->count());
        $this->assertSame(1, $other->emailAccounts()->count());
        $this->assertSame(1, $this->user->emailAccounts()->count());
    }

    public function test_reconnect_updates_only_the_intended_account(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $this->connectGoogleAccount('222', 'sam@gmail.example');
        [$a, $b] = $this->user->emailAccounts()->get();
        $a->forceFill(['status' => 'reauth_required', 'status_message' => 'expired'])->save();
        $a->update(['nickname' => 'Home']);

        $this->connectGoogleAccount('111', 'alex@gmail.example', $a->id, ['token' => ['access_token' => 'ya29.renewed']]);

        $this->assertSame('alex@gmail.example', $this->lastAuthQuery['login_hint']);
        $this->assertSame('reconnected', $this->oauthFlash()['status']);
        $a->refresh();
        $this->assertSame(['connected', null, 'Home', 'ya29.renewed'], [$a->status, $a->status_message, $a->nickname, $a->credential->access_token]);
        $this->assertSame('ya29.synthetic-access-222', $b->credential->fresh()->access_token);
        $this->assertSame(2, $this->user->emailAccounts()->count());
    }

    public function test_reconnecting_with_a_different_google_identity_is_rejected(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $a = $this->user->emailAccounts()->sole();

        $this->connectGoogleAccount('999', 'mallory@gmail.example', $a->id);

        $this->assertSame('account_mismatch', $this->oauthFlash()['reason']);
        $a->refresh();
        $this->assertSame(['111', 'alex@gmail.example', 'ya29.synthetic-access-111'], [$a->provider_account_id, $a->email, $a->credential->access_token]);
        $this->assertSame(1, EmailAccount::count());
    }

    public function test_cannot_reconnect_disconnect_or_remove_another_users_account(): void
    {
        $foreign = EmailAccount::factory()->create();

        $this->post("/email-accounts/{$foreign->id}/reconnect")->assertNotFound();
        $this->post("/email-accounts/{$foreign->id}/disconnect")->assertNotFound();
        $this->delete("/email-accounts/{$foreign->id}")->assertNotFound();
        $this->assertSame('connected', $foreign->fresh()->status);
    }

    public function test_disconnect_deletes_tokens_and_cache_but_never_calls_gmail(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $this->connectGoogleAccount('222', 'sam@gmail.example');
        [$a, $b] = $this->user->emailAccounts()->get();
        EmailMessage::factory()->create(['email_account_id' => $a->id]);
        Http::assertSentCount(4);

        $this->post("/email-accounts/{$a->id}/disconnect")->assertRedirect();

        $a->refresh();
        $this->assertSame(['disconnected', false], [$a->status, $a->is_default]);
        $this->assertNull($a->credential);
        $this->assertSame(0, $a->messages()->count());
        $this->assertTrue($b->fresh()->is_default, 'the next connected account becomes the default');
        Http::assertSentCount(4); // no Gmail delete and no token revocation
    }

    public function test_remove_deletes_the_account_and_everything_stored_for_it(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $a = $this->user->emailAccounts()->sole();
        EmailMessage::factory()->create(['email_account_id' => $a->id]);

        $this->delete("/email-accounts/{$a->id}")->assertRedirect();

        $this->assertSame(0, EmailAccount::count());
        $this->assertSame(0, DB::table('email_account_credentials')->count());
        $this->assertSame(0, DB::table('email_messages')->count());
    }

    // ---- Credential security ------------------------------------------------------------------

    public function test_tokens_are_encrypted_at_rest(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example');

        $raw = DB::table('email_account_credentials')->first();
        $this->assertStringNotContainsString('synthetic', $raw->access_token);
        $this->assertStringNotContainsString('synthetic', $raw->refresh_token);
        $this->assertSame('ya29.synthetic-access-111', decrypt($raw->access_token, false));
    }

    public function test_no_credentials_reach_the_browser_or_the_logs(): void
    {
        $logged = [];
        Event::listen(MessageLogged::class, function (MessageLogged $e) use (&$logged) {
            $logged[] = $e->message.json_encode($e->context);
        });

        $this->connectGoogleAccount('111', 'alex@gmail.example');
        $this->connectGoogleAccount('999', 'x@gmail.example', $this->user->emailAccounts()->sole()->id);
        $this->connectGoogleAccount('333', 'y@gmail.example', overrides: ['tokenStatus' => 400, 'token' => ['error' => 'invalid_grant', 'access_token' => null]]);
        $page = $this->get('/dashboard')->getContent().$this->get('/settings/accounts')->getContent();

        foreach (['synthetic-access', 'synthetic-refresh', self::CLIENT_SECRET, '4/synthetic-code', $this->lastNonce] as $secret) {
            $this->assertStringNotContainsString($secret, $page);
            $this->assertStringNotContainsString($secret, implode("\n", $logged));
        }
    }

    public function test_failed_gmail_verification_leaves_no_partial_account_or_credentials(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example', overrides: ['profileStatus' => 503, 'profile' => []]);

        $this->assertSame('temporary', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
        $this->assertSame(0, DB::table('email_account_credentials')->count());
    }

    public function test_new_account_without_offline_access_is_not_stored(): void
    {
        $this->connectGoogleAccount('111', 'alex@gmail.example', overrides: ['token' => ['refresh_token' => null]]);

        $this->assertSame('exchange_failed', $this->oauthFlash()['reason']);
        $this->assertSame(0, EmailAccount::count());
    }

    // ---- Permission upgrade (Phase 06) ---------------------------------------------------------

    private const READONLY = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly';

    private const MODIFY = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify';

    private function upgrade(EmailAccount $account, string $sub, string $email, array $extra = [], ?string $scope = self::MODIFY)
    {
        $this->fakeGoogle($sub, $email, ['token' => ['scope' => $scope, 'access_token' => 'ya29.upgraded']]);
        $location = $this->post("/email-accounts/{$account->id}/upgrade")->assertRedirect()->headers->get('Location');
        parse_str((string) parse_url($location, PHP_URL_QUERY), $query);
        $this->lastNonce = $query['nonce'];
        $this->lastAuthQuery = $query;

        return $this->googleCallback($query['state'], $extra);
    }

    private function readOnlyAccount(string $sub = '111', string $email = 'alex@gmail.example'): EmailAccount
    {
        $this->connectGoogleAccount($sub, $email, overrides: ['token' => ['scope' => self::READONLY]]);
        $account = $this->user->emailAccounts()->where('provider_account_id', $sub)->sole();
        $account->update(['nickname' => 'Home']);
        $this->assertFalse($account->canModify());

        return $account;
    }

    public function test_upgrade_requests_modify_for_the_same_identity_and_keeps_the_account(): void
    {
        $account = $this->readOnlyAccount();

        $this->upgrade($account, '111', 'alex@gmail.example');

        $this->assertSame('https://www.googleapis.com/auth/gmail.modify', explode(' ', $this->lastAuthQuery['scope'])[3]);
        $this->assertSame('alex@gmail.example', $this->lastAuthQuery['login_hint']);
        $this->assertSame('upgraded', $this->oauthFlash()['status']);
        $account->refresh();
        $this->assertTrue($account->canModify());
        $this->assertSame(['connected', 'Home', 'ya29.upgraded'], [$account->status, $account->nickname, $account->credential->access_token]);
        $this->assertSame(1, EmailAccount::count());
    }

    public function test_cancelled_upgrade_keeps_the_existing_grant(): void
    {
        $account = $this->readOnlyAccount();
        $token = $account->credential->access_token;

        $this->upgrade($account, '111', 'alex@gmail.example', ['error' => 'access_denied']);

        $this->assertSame('denied', $this->oauthFlash()['reason']);
        $this->assertStringContainsString('Nothing was changed', $this->oauthFlash()['message']);
        $account->refresh();
        $this->assertSame(['connected', $token], [$account->status, $account->credential->access_token]);
        $this->assertFalse($account->canModify());
    }

    public function test_partial_grant_is_detected_from_the_granted_scopes(): void
    {
        $account = $this->readOnlyAccount();

        // The consent screen returned successfully, but the modify box was unchecked.
        $this->upgrade($account, '111', 'alex@gmail.example', scope: self::READONLY);

        $this->assertSame('upgrade_declined', $this->oauthFlash()['reason']);
        $account->refresh();
        $this->assertSame('connected', $account->status);
        $this->assertFalse($account->canModify());
    }

    public function test_upgrade_with_a_different_google_identity_changes_nothing(): void
    {
        $account = $this->readOnlyAccount();
        $token = $account->credential->access_token;

        $this->upgrade($account, '999', 'mallory@gmail.example');

        $this->assertSame('account_mismatch', $this->oauthFlash()['reason']);
        $account->refresh();
        $this->assertSame([$token, false, 1], [$account->credential->access_token, $account->canModify(), EmailAccount::count()]);
    }

    public function test_accounts_report_their_own_permission_level(): void
    {
        $readOnly = $this->readOnlyAccount('111', 'alex@gmail.example');
        $this->connectGoogleAccount('222', 'sam@gmail.example', overrides: ['token' => ['scope' => self::MODIFY]]);

        $accounts = collect($this->get('/dashboard')->viewData('page')['props']['mailbox']['accounts'])->keyBy('email');

        $this->assertFalse($accounts['alex@gmail.example']['canModify']);
        $this->assertTrue($accounts['sam@gmail.example']['canModify']);
        $this->assertArrayNotHasKey('scopes', $accounts['sam@gmail.example']);
        $this->post("/email-accounts/{$readOnly->id}/upgrade")->assertRedirect();
    }

    public function test_browsing_mail_does_not_use_up_the_upgrade_rate_limit(): void
    {
        $readOnly = $this->readOnlyAccount('111', 'alex@gmail.example');

        // Each rate limit has its own counter; plain throttle:N,1 would share one per user (the live 429).
        for ($i = 0; $i < 15; $i++) {
            $this->post('/mail/uploads')->assertStatus(302); // refused by validation, still counted by its limiter
        }
        $this->post("/email-accounts/{$readOnly->id}/upgrade")->assertRedirectContains('https://accounts.google.com/');
    }

    public function test_cannot_upgrade_another_users_account(): void
    {
        $foreign = EmailAccount::factory()->create();

        $this->post("/email-accounts/{$foreign->id}/upgrade")->assertNotFound();
    }
}
