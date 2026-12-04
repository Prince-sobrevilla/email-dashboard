<?php

namespace Tests\Feature;

use App\Models\MailListCache;
use App\Models\User;
use App\Services\Mail\MailboxService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

class PersistentMailboxTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    public function test_cached_results_survive_process_cache_loss_and_stale_checks_use_history_only(): void
    {
        $user = User::factory()->create();
        $account = $this->gmailAccount($user, 'a');
        $this->fillInbox('a', 60);
        $this->fakeGmail();
        $service = app(MailboxService::class);
        $view = ['folder' => 'inbox', 'unified' => true];
        $first = $service->list($account, $view);
        Cache::flush();
        $this->gmailCalls = [];
        $again = $service->list($account->fresh(), $view);
        $this->assertSame($first['threads'], $again['threads']);
        $this->assertEmpty($this->gmailCalls);
        $lock = Cache::lock("mailbox:list:{$account->id}", 1800);
        $this->assertTrue($lock->get());
        $this->assertSame('busy', $service->list($account->fresh(), $view, fresh: true)['sync']);
        $lock->release();
        $this->travel(91)->seconds(); // past the background-sync window (60 s interval + 30 s), when reads check history themselves
        $again = $service->list($account->fresh(), $view);
        $this->assertSame($first['threads'], $again['threads']);
        $this->assertCount(1, $this->gmailCallsMatching('#GET /history#'));
        $this->assertEmpty($this->gmailCallsMatching('#GET /messages#'));
        $this->assertStringNotContainsString('Synthetic', DB::table('mail_list_cache')->value('payload'));
        $this->assertSame(1, $user->mailListCaches()->count());
        $relative = ['q' => 'newer_than:7d', 'unified' => true];
        $service->list($account->fresh(), $relative);
        $this->travel(61)->seconds();
        $this->gmailCalls = [];
        $service->list($account->fresh(), $relative);
        $this->assertCount(1, $this->gmailCallsMatching('#GET /messages\?#'), 'relative date searches expire even when history is unchanged');
    }

    public function test_bootstrap_is_local_owned_and_temporary_failures_keep_saved_rows(): void
    {
        $user = User::factory()->create();
        $account = $this->gmailAccount($user, 'a');
        $this->fillInbox('a', 5);
        $this->fakeGmail();
        $service = app(MailboxService::class);
        $view = ['folder' => 'inbox', 'unified' => true];
        $first = $service->list($account, $view);
        $this->gmailCalls = [];
        $boot = $service->bootstrap($user, $view);
        $this->assertCount(5, $boot['pages'][$account->id]['threads']);
        $this->assertEmpty($service->bootstrap(User::factory()->create())['pages']);
        $this->assertEmpty($this->gmailCalls);
        $this->failGmail('a', '#GET /history#', [503, 503, 503]);
        $fallback = $service->list($account->fresh(), $view, fresh: true);
        $this->assertTrue($fallback['stale']);
        $this->assertSame($first['threads'], $fallback['threads']);
        $this->assertSame(1, MailListCache::count());
        $service->list($account->fresh(), ['q' => 'is:unread', 'unified' => true]);
        $restored = $service->cached($account->fresh(), ['q' => 'is:unread', 'folder' => 'sent', 'category' => 'primary', 'unified' => true]);
        $this->assertCount(5, $restored['threads'], 'irrelevant rail folder/category must not hide a cached Gmail search');
    }

    public function test_new_history_messages_fetch_only_new_metadata_and_rebuild_the_head(): void
    {
        $user = User::factory()->create();
        $account = $this->gmailAccount($user, 'a');
        $this->fillInbox('a', 5);
        $this->fakeGmail();
        $service = app(MailboxService::class);
        $view = ['folder' => 'inbox', 'unified' => true];
        $service->list($account, $view);
        $this->addMessages('a', [['new1', 'tnew1', ['INBOX', 'UNREAD'], ['time' => 1800000000]]]);
        $this->mailboxes['a']['historyId'] = '1010';
        $this->mailboxes['a']['history'] = [['id' => '1010', 'messagesAdded' => [['message' => ['id' => 'new1', 'threadId' => 'tnew1']]]]];
        $this->gmailCalls = [];
        $page = $service->list($account->fresh(), $view, fresh: true);
        $this->assertSame("{$account->id}:tnew1", $page['threads'][0]['id']);
        $this->assertCount(1, $this->gmailCallsMatching('#format=metadata#'));
    }
}
