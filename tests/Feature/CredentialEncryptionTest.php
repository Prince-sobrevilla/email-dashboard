<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\EmailAccountCredential;
use App\Models\EmailMessage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** Synthetic credentials only. */
class CredentialEncryptionTest extends TestCase
{
    use RefreshDatabase;

    private const ACCESS = 'ya29.synthetic-access-token-for-tests';

    private const REFRESH = '1//synthetic-refresh-token-for-tests';

    private function credential(): EmailAccountCredential
    {
        return EmailAccount::factory()->create()->credential()->create([
            'access_token' => self::ACCESS,
            'refresh_token' => self::REFRESH,
            'expires_at' => now()->addHour(),
            'scopes' => ['openid', 'email'],
            'token_type' => 'Bearer',
        ]);
    }

    public function test_tokens_are_encrypted_at_rest()
    {
        $credential = $this->credential();
        $raw = DB::table('email_account_credentials')->where('id', $credential->id)->first();

        $this->assertStringNotContainsString('synthetic', $raw->access_token);
        $this->assertStringNotContainsString('synthetic', $raw->refresh_token);
        $this->assertSame(self::ACCESS, Crypt::decryptString($raw->access_token));
        $this->assertSame(self::REFRESH, $credential->fresh()->refresh_token);
    }

    public function test_tokens_never_serialize()
    {
        $credential = $this->credential();
        $account = $credential->emailAccount->load('credential');

        $this->assertArrayNotHasKey('access_token', $credential->toArray());
        $this->assertArrayNotHasKey('refresh_token', $credential->toArray());
        $this->assertArrayNotHasKey('credential', $account->toArray());
        $this->assertStringNotContainsString('synthetic', $account->toJson());
        $this->assertStringNotContainsString('synthetic', json_encode($account->toClient()));
    }

    public function test_tokens_never_reach_inertia_props()
    {
        $credential = $this->credential();
        $user = $credential->emailAccount->user;

        $html = $this->actingAs($user)->get('/settings/accounts')->assertOk()->getContent();
        $json = $this->actingAs($user)->get('/dashboard', ['X-Inertia' => 'true'])->getContent();

        foreach ([$html, $json] as $body) {
            $this->assertStringNotContainsString('synthetic', $body);
            $this->assertStringNotContainsString('access_token', $body);
        }
    }

    public function test_cached_message_bodies_are_encrypted_and_hidden()
    {
        $message = EmailMessage::factory()->create(['body_text' => 'Secret body text', 'body_html' => '<p>Secret body</p>']);

        $raw = DB::table('email_messages')->where('id', $message->id)->first();
        $this->assertStringNotContainsString('Secret', $raw->body_text);
        $this->assertStringNotContainsString('Secret', $raw->body_html);
        $this->assertArrayNotHasKey('body_text', $message->toArray());
        $this->assertSame('Secret body text', $message->fresh()->body_text);
    }

    public function test_sync_errors_are_stored_without_tokens()
    {
        $state = EmailAccount::factory()->create()->syncState()->create([
            'last_error' => 'HTTP 401 with Bearer '.self::ACCESS.' and refresh_token='.self::REFRESH,
        ]);

        $this->assertStringNotContainsString('synthetic', $state->fresh()->last_error);
        $this->assertStringContainsString('[redacted]', $state->fresh()->last_error);
    }
}
