<?php

namespace Tests\Feature;

use App\Exceptions\GoogleAuthException;
use App\Models\User;
use App\Services\Google\GoogleOAuthService;
use App\Services\Mail\GmailProvider;
use Illuminate\Foundation\Http\Middleware\ValidateCsrfToken;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

class SecurityAuditTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    public function test_application_headers_and_private_responses_are_hardened(): void
    {
        $user = User::factory()->create();
        $this->actingAs($user)->get('/dashboard')->assertOk()
            ->assertHeader('X-Content-Type-Options', 'nosniff')
            ->assertHeader('X-Frame-Options', 'SAMEORIGIN')
            ->assertHeader('Referrer-Policy', 'same-origin')
            ->assertHeader('Cache-Control', 'no-store, private');
        $this->getJson('/mail/sync-status')->assertOk()->assertHeader('Cache-Control', 'no-store, private');
        Route::get('/audit-download-policy', fn () => response('synthetic', 200, ['Content-Security-Policy' => "default-src 'none'; sandbox"]));
        $this->get('/audit-download-policy')->assertHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    }

    public function test_real_csrf_middleware_rejects_missing_token_and_allows_valid_token(): void
    {
        $this->app->bind(ValidateCsrfToken::class, EnforcedAuditCsrf::class);
        $user = User::factory()->create();
        $a = $this->gmailAccount($user);
        $a->mailListCaches()->create(['cache_key' => 'labels', 'payload' => ['counts' => ['inbox' => 2]]]);
        config(['app.debug' => false]);
        $this->actingAs($user)->postJson("/email-accounts/{$a->id}/cache", ['confirm' => true])->assertStatus(419);
        $this->assertSame(1, $a->mailListCaches()->count());
        $token = str_repeat('s', 40);
        $this->withSession(['_token' => $token])->withHeader('X-CSRF-TOKEN', $token)
            ->patch('/settings/preferences', ['sync' => ['enabled' => true]])->assertSessionHasNoErrors();
        $this->assertFalse(config('mailbox.background_sync'));
    }

    public function test_production_error_json_has_no_private_exception_or_trace(): void
    {
        config(['app.debug' => false]);
        Route::get('/audit-synthetic-failure', fn () => throw new \RuntimeException('synthetic-private-marker'));
        $response = $this->getJson('/audit-synthetic-failure')->assertStatus(500)->assertJsonPath('message', 'Server Error');
        $this->assertStringNotContainsString('synthetic-private-marker', $response->getContent());
        $response->assertJsonMissingPath('trace')->assertJsonMissingPath('file');
    }

    public function test_fixed_google_clients_do_not_follow_external_or_internal_redirects(): void
    {
        $account = $this->gmailAccount();
        $seen = [];
        Http::fake(function ($request, $options) use (&$seen) {
            $seen[] = $options['allow_redirects'] ?? null;

            return Http::response([], 302, ['Location' => 'http://127.0.0.1/internal-synthetic']);
        });
        try {
            app(GmailProvider::class)->profile($account);
            $this->fail('A redirect is not a valid Gmail profile.');
        } catch (GoogleAuthException) {
            $this->assertSame([false], $seen);
        }
        app(GoogleOAuthService::class)->refresh('synthetic-refresh');
        $this->assertSame([false, false], $seen);
        Http::assertSentCount(2);
    }

    public function test_malformed_account_ids_cannot_reach_a_provider(): void
    {
        $this->actingAs(User::factory()->create())->getJson('/mail/accounts/'.rawurlencode('1 OR 1=1').'/threads?cached=1')->assertNotFound();
        Http::assertNothingSent();
    }
}

// Laravel intentionally bypasses CSRF in tests; this test-only subclass exercises the real token check.
class EnforcedAuditCsrf extends ValidateCsrfToken
{
    protected function runningUnitTests()
    {
        return false;
    }
}
