<?php

namespace Tests\Feature;

use App\Models\EmailMessage;
use App\Models\User;
use App\Services\Mail\GmailProvider;
use App\Services\Mail\MailboxService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

class UnifiedMailboxTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    public function test_eleven_synthetic_account_performance_and_cache_growth(): void
    {
        $user = User::factory()->create();
        $accounts = [];
        for ($i = 0; $i < 11; $i++) {
            $key = 'account'.$i;
            $accounts[] = $this->gmailAccount($user, $key);
            $this->fillInbox($key, 1000);
        }
        $this->fakeGmail();
        $mailbox = app(MailboxService::class);
        $metrics = [];
        foreach (['cold', 'cached', 'older', 'search'] as $stage) {
            GmailProvider::$requests = 0;
            $start = hrtime(true);
            $rows = 0;
            foreach ($accounts as $account) {
                $mailbox->labels($account, false, true);
                $result = $mailbox->list($account, ['folder' => 'inbox', 'unified' => true, 'before' => 2000000000, ...($stage === 'search' ? ['q' => 'is:unread'] : [])], $stage === 'older' ? 'p20' : null);
                $rows += count($result['threads']);
            }
            $metrics[$stage] = ['ms' => round((hrtime(true) - $start) / 1e6, 2), 'gmail_requests' => GmailProvider::$requests, 'rows' => $rows];
        }
        $bytes = (int) DB::table('email_messages')->selectRaw('SUM(LENGTH(subject)+LENGTH(snippet)+LENGTH(from_name)+LENGTH(from_email)+LENGTH(recipients)) AS bytes')->value('bytes');
        $this->assertSame(440, EmailMessage::count());
        $this->assertSame(0, $metrics['cached']['gmail_requests']);
        $this->assertGreaterThan(0, $bytes);
        echo PHP_EOL.json_encode(['synthetic' => true, 'database' => config('database.default'), 'accounts' => 11, 'stages' => $metrics, 'cached_messages' => 440, 'encrypted_metadata_bytes' => $bytes]).PHP_EOL;
    }

    public function test_unified_streams_use_small_independent_pages_and_reuse_encrypted_cache(): void
    {
        $user = User::factory()->create();
        $a = $this->gmailAccount($user, 'a');
        $b = $this->gmailAccount($user, 'b');
        $this->fillInbox('a', 120);
        $this->fillInbox('b', 80);
        $this->fakeGmail();
        foreach ([$a, $b] as $account) {
            $url = "/mail/accounts/{$account->id}/threads/search";
            $first = $this->actingAs($user)->postJson($url, ['unified' => true, 'folder' => 'inbox', 'before' => 2000000000])->assertOk();
            $this->assertCount(20, $first->json('threads'));
            $this->assertSame('p20', $first->json('nextPageToken'));
            $this->assertSame((string) $account->id, $first->json('threads.0.accountId'));
            $next = $this->postJson($url, ['unified' => true, 'folder' => 'inbox', 'before' => 2000000000, 'pageToken' => 'p20'])->assertOk();
            $this->assertEmpty(array_intersect(array_column($first->json('threads'), 'id'), array_column($next->json('threads'), 'id')));
            $again = $this->postJson($url, ['unified' => true, 'folder' => 'inbox', 'before' => 2000000000])->assertOk();
            $this->assertSame(0, $again->json('stats.fetched'));
        }
        $this->assertSame(80, EmailMessage::count());
        $this->assertStringNotContainsString('Synthetic', DB::table('email_messages')->value('subject'));
    }

    public function test_search_reaches_provider_and_cutoff_defers_new_arrivals(): void
    {
        $user = User::factory()->create();
        $a = $this->gmailAccount($user, 'a');
        $this->addMessages('a', [
            ['aa', 'taa', ['INBOX', 'UNREAD'], ['time' => 1700000000]],
            ['bb', 'tbb', ['INBOX'], ['time' => 1700000001]],
            ['cc', 'tcc', ['INBOX', 'UNREAD'], ['time' => 1900000000]],
        ]);
        $this->fakeGmail();
        $this->assertSame(0, EmailMessage::count());
        $result = $this->actingAs($user)->postJson("/mail/accounts/{$a->id}/threads/search", ['q' => 'is:unread', 'unified' => true, 'before' => 1800000000])->assertOk();
        $this->assertCount(1, $result->json('threads'));
        $this->assertSame("{$a->id}:taa", $result->json('threads.0.id'));
        $this->assertNotEmpty($this->gmailCallsMatching('#q=.*is%3Aunread.*before%3A1800000000#'));
    }

    public function test_search_and_cursors_cannot_escape_ownership_even_for_owner(): void
    {
        $owner = User::factory()->create(['role' => 'owner']);
        $foreign = $this->gmailAccount(null, 'b');
        $this->fakeGmail();
        $this->actingAs($owner)->postJson("/mail/accounts/{$foreign->id}/threads/search", ['q' => 'is:unread', 'pageToken' => 'p20', 'unified' => true])->assertNotFound();
        $this->assertEmpty($this->gmailCalls);
    }

    public function test_unified_validation_and_account_labels_are_still_scoped(): void
    {
        $user = User::factory()->create();
        $a = $this->gmailAccount($user, 'a');
        $this->fakeGmail();
        $url = "/mail/accounts/{$a->id}/threads/search";
        $this->actingAs($user)->postJson($url, ['before' => '-1', 'pageToken' => '../foreign', 'q' => str_repeat('a', 1001)])->assertUnprocessable();
        $this->postJson($url, ['label' => 999, 'unified' => true])->assertNotFound();
    }

    public function test_expired_provider_cursor_has_safe_refresh_instruction(): void
    {
        $user = User::factory()->create();
        $a = $this->gmailAccount($user, 'a');
        $this->failGmail('a', '#GET /messages$#', [400]);
        $this->fakeGmail();
        $this->actingAs($user)->postJson("/mail/accounts/{$a->id}/threads/search", ['pageToken' => 'expired', 'unified' => true])->assertStatus(502)->assertJsonPath('reason', 'cursor_expired');
    }
}
