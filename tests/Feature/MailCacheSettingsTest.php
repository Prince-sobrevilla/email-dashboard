<?php

namespace Tests\Feature;

use App\Models\MailNotification;
use App\Models\User;
use App\Services\Mail\MailboxService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

class MailCacheSettingsTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    public function test_confirmed_cleanup_is_local_scoped_and_preserves_connection_and_history(): void
    {
        $user = User::factory()->create();
        $a = $this->gmailAccount($user, 'a');
        $b = $this->gmailAccount($user, 'b');
        $this->fillInbox('a', 5);
        $this->fillInbox('b', 5);
        $this->fakeGmail();
        $service = app(MailboxService::class);
        $service->list($a, ['folder' => 'inbox']);
        $service->list($b, ['folder' => 'inbox']);
        $cursor = $a->syncState->fresh()->history_id;
        $credential = $a->credential->getRawOriginal('access_token');
        $draft = $a->drafts()->create(['subject' => 'Synthetic draft', 'sync_status' => 'local']);
        $a->preferences()->create(['signature' => 'Keep this']);
        $notice = MailNotification::forceCreate(['user_id' => $user->id, 'email_account_id' => $a->id,
            'email_message_id' => $a->messages()->first()->id, 'message_key' => hash('sha256', 'synthetic'), 'silent' => true]);
        Cache::put("mailbox:unread:{$a->id}", 5, 3600);
        $calls = count($this->gmailCalls);

        $this->actingAs($user)->post("/email-accounts/{$a->id}/cache", ['confirm' => true])->assertSessionHasNoErrors();

        $this->assertSame(0, $a->messages()->count());
        $this->assertSame(0, $a->threads()->count());
        $this->assertSame(0, $a->mailListCaches()->count());
        $this->assertSame(5, $b->messages()->count());
        $this->assertSame($cursor, $a->syncState->fresh()->history_id);
        $this->assertSame($credential, $a->credential->fresh()->getRawOriginal('access_token'));
        $this->assertSame('connected', $a->fresh()->status);
        $this->assertSame('Keep this', $a->preferences()->first()->signature);
        $this->assertNotNull($draft->fresh());
        $this->assertNull($notice->fresh()->email_message_id);
        $this->assertFalse(Cache::has("mailbox:unread:{$a->id}"));
        $this->assertSame($calls, count($this->gmailCalls));
    }

    public function test_cleanup_requires_confirmation_ownership_and_an_idle_account(): void
    {
        $user = User::factory()->create();
        $a = $this->gmailAccount($user, 'a');
        $other = $this->gmailAccount(User::factory()->create(), 'b');
        $a->mailListCaches()->create(['cache_key' => 'labels', 'payload' => ['counts' => ['inbox' => 7]]]);
        $this->fakeGmail();
        $this->actingAs($user)->post("/email-accounts/{$a->id}/cache")->assertSessionHasErrors('confirm');
        $this->post("/email-accounts/{$other->id}/cache", ['confirm' => true])->assertNotFound();
        foreach (['list', 'sync'] as $kind) {
            $lock = Cache::lock("mailbox:{$kind}:{$a->id}", 1800);
            $lock->get();
            $this->post("/email-accounts/{$a->id}/cache", ['confirm' => true])->assertSessionHasErrors('cache');
            $this->assertSame(1, $a->mailListCaches()->count());
            $this->assertFalse(Cache::lock("mailbox:{$kind}:{$a->id}", 1800)->get(), 'Cleanup must not release another operation’s lock.');
            $lock->release();
        }
        $this->post("/email-accounts/{$a->id}/cache", ['confirm' => true])->assertSessionHasNoErrors();
        $this->assertSame(0, $a->mailListCaches()->count());
        $this->assertCount(0, $this->gmailCalls);
    }
}
