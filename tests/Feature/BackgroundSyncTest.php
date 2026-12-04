<?php

namespace Tests\Feature;

use App\Jobs\SyncMailbox;
use App\Models\EmailAccount;
use App\Models\MailNotification;
use App\Models\User;
use App\Services\Mail\BackgroundSync;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Queue;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

/** Phase 08 background sync and notifications, against the mocked Gmail API only (no real mailbox). */
class BackgroundSyncTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    private User $user;

    private EmailAccount $account;

    protected function setUp(): void
    {
        parent::setUp();
        $this->user = User::factory()->create();
        $this->account = $this->gmailAccount($this->user, 'a');
        $this->fakeGmail();
        config(['mailbox.background_sync' => true]); // the server switch is off in tests by default; Gmail here is the fake
    }

    private function runSync(?EmailAccount $account = null): void
    {
        app()->call([new SyncMailbox(($account ?? $this->account)->id), 'handle']); // as a worker would, even under Queue::fake
    }

    /** A new message arrives in Gmail and appears in history after the given cursor. */
    private function arrive(string $key, string $id, array $labels = ['INBOX', 'CATEGORY_PERSONAL', 'UNREAD'], ?int $history = null): void
    {
        $this->addMessages($key, [[$id, 't'.$id, $labels, ['time' => now()->timestamp]]]);
        $next = (string) ($history ?? ((int) $this->mailboxes[$key]['historyId'] + 5));
        $this->mailboxes[$key]['history'][] = ['id' => $next, 'messagesAdded' => [['message' => ['id' => $id, 'threadId' => 't'.$id, 'labelIds' => $labels]]]];
        $this->mailboxes[$key]['historyId'] = $next;
    }

    private function state(?EmailAccount $account = null)
    {
        return ($account ?? $this->account)->syncState()->first();
    }

    private function age(int $seconds, ?EmailAccount $account = null): void
    {
        ($account ?? $this->account)->syncState()->update(['last_attempted_at' => now()->subSeconds($seconds), 'last_synced_at' => now()->subSeconds($seconds)]);
    }

    public function test_the_first_sync_stores_a_cursor_and_never_notifies_about_existing_mail(): void
    {
        $this->fillInbox('a', 5);

        $this->runSync();

        $this->assertSame('1000', $this->state()->history_id);
        $this->assertSame(0, MailNotification::count());
        $this->assertCount(0, $this->gmailCallsMatching('#/messages#'), 'no mail is read on the first sync');
    }

    public function test_new_mail_is_applied_from_history_and_notified_once(): void
    {
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);

        $this->runSync();

        $this->assertSame('1005', $this->state()->history_id);
        $this->assertSame(1, MailNotification::count());
        $n = MailNotification::sole();
        $this->assertSame($this->user->id, $n->user_id);
        $this->assertFalse($n->silent);
        // The dashboard's first page was refreshed in the cache: the next visit shows the new mail with no Gmail call.
        $calls = count($this->gmailCalls);
        $this->actingAs($this->user)->get('/dashboard')->assertInertia(fn (Assert $page) => $page
            ->where("mailbox.cached.pages.{$this->account->id}.threads.0.id", "{$this->account->id}:tn1"));
        $this->assertSame($calls, count($this->gmailCalls));

        // The same history replayed (a restart before the cursor was saved, a reconnect) never notifies twice.
        $this->account->syncState()->update(['history_id' => '1000']);
        $this->age(120);
        $this->runSync();
        $this->assertSame(1, MailNotification::count());
    }

    public function test_only_unread_inbox_mail_from_others_is_notified_and_preferences_apply(): void
    {
        $this->runSync();
        $this->arrive('a', 'n1', ['INBOX', 'CATEGORY_PROMOTIONS', 'UNREAD']);
        $this->arrive('a', 'n2', ['SENT']);
        $this->arrive('a', 'n3', ['INBOX', 'CATEGORY_PERSONAL']); // already read
        $this->arrive('a', 'n4', ['SPAM', 'UNREAD']);
        $this->age(120);
        $this->runSync();
        $this->assertSame(0, MailNotification::count(), 'Primary only by default');

        $this->actingAs($this->user)->patch('/settings/preferences', ['notifications' => ['onlyPrimary' => false]])->assertSessionHasNoErrors();
        $this->arrive('a', 'n5', ['INBOX', 'CATEGORY_PROMOTIONS', 'UNREAD']);
        $this->age(120);
        $this->runSync();
        $this->assertSame(1, MailNotification::count());

        // Global toggle off, then a muted account: nothing is recorded.
        $this->patch('/settings/preferences', ['notifications' => ['newMail' => false]]);
        $this->arrive('a', 'n6');
        $this->age(120);
        $this->runSync();
        $this->patch('/settings/preferences', ['notifications' => ['newMail' => true]]);
        $this->patch("/email-accounts/{$this->account->id}", ['notificationsMuted' => true])->assertSessionHasNoErrors();
        $this->arrive('a', 'n7');
        $this->age(120);
        $this->runSync();
        $this->assertSame(1, MailNotification::count());
    }

    public function test_mail_arriving_in_quiet_hours_is_listed_silently_in_the_users_timezone(): void
    {
        $this->travelTo(now('Asia/Manila')->setTime(23, 30)->utc());
        $this->account->credential->forceFill(['expires_at' => now()->addHour()])->save(); // still valid after the time travel
        $this->actingAs($this->user)->patch('/settings/preferences', [
            'timezone' => 'Asia/Manila',
            'notifications' => ['quietHours' => true, 'quietStart' => '22:00', 'quietEnd' => '07:00'],
        ])->assertSessionHasNoErrors();
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);

        $this->runSync();

        $this->assertTrue(MailNotification::sole()->silent);
        $this->getJson('/mail/sync-status')->assertJsonPath('quiet', true);
        $this->travelTo(now('Asia/Manila')->setTime(8, 0)->utc());
        $this->getJson('/mail/sync-status')->assertJsonPath('quiet', false);
    }

    public function test_an_expired_cursor_resets_without_notifying(): void
    {
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->mailboxes['a']['historyExpired'] = true;
        $this->age(120);

        $this->runSync();

        $this->assertSame(0, MailNotification::count());
        $this->assertSame('idle', $this->state()->status);
    }

    public function test_the_scheduler_queues_only_due_accounts_and_never_twice(): void
    {
        Queue::fake();
        $other = $this->gmailAccount($this->user, 'b');
        $off = $this->gmailAccount(User::factory()->create(), 'c');
        $off->user->preferences()->create(['sync' => ['enabled' => false]]);
        $paused = $this->gmailAccount($this->user, 'd', ['status' => 'reauth_required']);
        $gone = $this->gmailAccount($this->user, 'e', ['status' => 'disconnected']);
        $other->syncState()->create(['history_id' => '1000', 'last_attempted_at' => now()->subSeconds(10), 'last_synced_at' => now()->subSeconds(10)]);

        $this->artisan('app:sync-mailboxes')->assertSuccessful();
        $this->artisan('app:sync-mailboxes')->assertSuccessful();

        Queue::assertPushed(SyncMailbox::class, 1); // unique: the second tick does not queue it again
        Queue::assertPushed(SyncMailbox::class, fn ($job) => $job->accountId === $this->account->id);
        $this->assertSame(0, count($this->gmailCalls), 'the scheduler itself never calls Gmail');
        unset($paused, $gone);
    }

    public function test_the_interval_setting_decides_when_an_account_is_due(): void
    {
        $sync = app(BackgroundSync::class);
        $this->runSync();
        $this->age(45);
        $this->assertFalse($sync->isDue($this->account->fresh()), '60 s default');

        $this->actingAs($this->user)->patch('/settings/preferences', ['sync' => ['seconds' => 30]])->assertSessionHasNoErrors();
        $this->assertTrue($sync->isDue($this->account->fresh()));
        $this->patch('/settings/preferences', ['sync' => ['seconds' => 45]])->assertSessionHasErrors('sync.seconds');
    }

    public function test_a_running_sync_is_not_overlapped(): void
    {
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);
        $lock = Cache::lock("mailbox:sync:{$this->account->id}", 60);
        $lock->get();
        $calls = count($this->gmailCalls);

        $this->runSync();

        $this->assertSame($calls, count($this->gmailCalls));
        $this->assertSame('1000', $this->state()->history_id);
        $lock->release();
    }

    public function test_rate_limits_back_off_and_are_never_reported_up_to_date(): void
    {
        $sync = app(BackgroundSync::class);
        $this->runSync();
        $this->age(120);
        $this->failGmail('a', '#GET /history#', [429, 429, 429, 429, 429], ['error' => ['code' => 429, 'status' => 'RESOURCE_EXHAUSTED']]);

        $this->runSync();

        $account = $this->account->fresh();
        $this->assertSame('rate_limited', $this->state()->status);
        $this->assertSame('rate_limited', $sync->health($account));
        $this->assertGreaterThanOrEqual(300, $sync->waitSeconds($account));
        $this->account->syncState()->update(['last_attempted_at' => now()->subSeconds(200)]);
        $this->assertFalse($sync->isDue($account->fresh()));

        // Retry failed accounts clears the backoff; a success makes it healthy again.
        Queue::fake();
        $this->actingAs($this->user)->postJson('/mail/sync', ['failed' => true])->assertJsonPath('queued', 1);
        $this->assertSame(0, $this->state()->retry_count);
        $this->mailboxes['a']['fail'] = [];
        $this->runSync();
        $this->assertSame('up_to_date', $sync->health($this->account->fresh()));
    }

    public function test_temporary_errors_double_the_wait_and_a_crashed_job_is_recorded(): void
    {
        $sync = app(BackgroundSync::class);
        $this->runSync();
        $this->age(120);
        $this->failGmail('a', '#GET /history#', [500, 500, 500, 500, 500, 500, 500, 500]);
        $this->runSync();
        $this->assertSame('temporary_error', $sync->health($this->account->fresh()));
        $this->assertSame(120, $sync->waitSeconds($this->account->fresh()));

        (new SyncMailbox($this->account->id))->failed(new \RuntimeException('worker crashed'));
        $this->assertSame(2, $this->state()->retry_count);
        $this->assertSame(240, $sync->waitSeconds($this->account->fresh()));
        $this->assertStringNotContainsString('worker crashed', (string) $this->state()->last_error);
    }

    public function test_expired_credentials_pause_the_account(): void
    {
        $this->runSync();
        $this->age(120);
        $this->failGmail('a', '#GET /history#', [401, 401], ['error' => ['code' => 401]]);
        config(['services.google.client_id' => 'id', 'services.google.client_secret' => 'secret', 'services.google.redirect' => 'http://127.0.0.1:8000/oauth/google/callback']);
        $this->account->credential->forceFill(['refresh_token' => null])->save();

        $this->runSync();

        $account = $this->account->fresh();
        $this->assertSame('reauth_required', $account->status);
        $this->assertSame('reconnect_required', app(BackgroundSync::class)->health($account));
        $this->assertFalse(app(BackgroundSync::class)->due()->contains('id', $account->id));
    }

    public function test_one_failing_account_does_not_stop_the_others(): void
    {
        $other = $this->gmailAccount($this->user, 'b');
        $this->runSync();
        $this->runSync($other);
        $this->arrive('a', 'n1');
        $this->arrive('b', 'm1');
        $this->age(120);
        $this->age(120, $other);
        $this->failGmail('a', '#GET /history#', array_fill(0, 8, 500));

        $this->artisan('app:sync-mailboxes')->assertSuccessful(); // sync queue: jobs run here

        $this->assertSame('error', $this->state()->status);
        $this->assertSame('idle', $this->state($other)->status);
        $this->assertSame(1, MailNotification::where('email_account_id', $other->id)->count());
        $healthyCursor = $this->state($other)->history_id;
        $this->mailboxes['a']['fail'] = [];
        $this->age(300);
        $this->runSync();
        $this->assertSame('idle', $this->state()->status);
        $this->assertSame(0, $this->state()->retry_count);
        $this->assertSame($healthyCursor, $this->state($other)->history_id);
        $this->assertSame(1, MailNotification::where('email_account_id', $this->account->id)->count());
    }

    public function test_an_interrupted_sync_is_recovered_after_a_restart(): void
    {
        $this->runSync();
        Cache::lock("mailbox:sync:{$this->account->id}", 1800)->get(); // a worker died holding it
        $this->account->syncState()->update(['status' => 'syncing', 'last_attempted_at' => now()->subMinutes(10)]);

        $due = app(BackgroundSync::class)->due();

        $this->assertTrue($due->contains('id', $this->account->id) || $this->state()->status === 'error');
        $this->assertSame('interrupted', $this->state()->error_reason);
        $this->age(120);
        $this->runSync();
        $this->assertSame('idle', $this->state()->status);
    }

    public function test_status_poll_reads_no_gmail_and_shows_only_the_users_own_data(): void
    {
        $stranger = User::factory()->create();
        $theirs = $this->gmailAccount($stranger, 'b');
        $this->runSync();
        $this->runSync($theirs);
        $this->arrive('a', 'n1', history: 1005);
        $this->arrive('b', 'm1', history: 1005);
        $this->age(120);
        $this->age(120, $theirs);
        $this->runSync();
        $this->runSync($theirs);
        $mine = MailNotification::where('user_id', $this->user->id)->sole();
        $other = MailNotification::where('user_id', $stranger->id)->sole();
        $calls = count($this->gmailCalls);

        // Several tabs polling: database reads only.
        for ($tab = 0; $tab < 5; $tab++) {
            $response = $this->actingAs($this->user)->getJson('/mail/sync-status?after=0')->assertOk();
        }
        $this->assertSame($calls, count($this->gmailCalls));
        $response->assertJsonCount(1, 'accounts')->assertJsonPath('accounts.0.id', (string) $this->account->id)
            ->assertJsonPath('accounts.0.health', 'up_to_date')
            ->assertJsonCount(1, 'notifications')->assertJsonPath('notifications.0.id', $mine->id)
            ->assertJsonPath('notifications.0.threadId', "{$this->account->id}:tn1")
            ->assertJsonPath('notifications.0.subject', 'Synthetic subject n1')
            ->assertJsonPath('unseen', 1);
        $this->assertStringNotContainsString('1005', $response->getContent(), 'the cursor itself is not sent');
        $this->getJson('/mail/sync-status?after='.$mine->id)->assertJsonCount(0, 'notifications');

        // Another user's notification cannot be marked read.
        $this->postJson('/mail/notifications/read', ['ids' => [$other->id]])->assertJsonPath('updated', 0);
        $this->postJson('/mail/notifications/read')->assertJsonPath('updated', 1);
        $this->assertNull($other->fresh()->read_at);
    }

    public function test_privacy_settings_hide_sender_and_subject(): void
    {
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);
        $this->runSync();
        $this->actingAs($this->user)->patch('/settings/preferences', ['notifications' => ['hideSender' => true, 'hideSubject' => true]]);

        $response = $this->getJson('/mail/sync-status')->assertJsonPath('notifications.0.sender', null)->assertJsonPath('notifications.0.subject', null);

        $this->assertStringNotContainsString('Synthetic', $response->getContent());
        $this->assertSame((string) $this->account->id, $response->json('notifications.0.accountId'));
    }

    public function test_unread_counts_update_from_background_sync(): void
    {
        $this->fillInbox('a', 2);
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);

        $this->runSync();

        $this->actingAs($this->user)->getJson('/mail/sync-status')->assertJsonPath('accounts.0.unread', 3);
    }

    public function test_reading_with_background_sync_on_adds_no_gmail_calls(): void
    {
        $this->fillInbox('a', 3);
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);
        $this->runSync();
        $calls = count($this->gmailCalls);

        $this->travel(50)->seconds(); // inside the interval the background cursor is trusted
        foreach (range(1, 3) as $tab) {
            $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads?folder=inbox&category=primary&unified=1")->assertOk();
        }

        $this->assertSame($calls, count($this->gmailCalls));
    }

    public function test_sync_now_queues_even_when_background_sync_is_off(): void
    {
        Queue::fake();
        $this->user->preferences()->create(['sync' => ['enabled' => false]]);
        $this->gmailAccount(User::factory()->create(), 'b');

        $this->actingAs($this->user)->postJson('/mail/sync')->assertJsonPath('queued', 1);

        Queue::assertPushed(SyncMailbox::class, fn ($job) => $job->accountId === $this->account->id);
        Queue::assertPushed(SyncMailbox::class, 1);
    }

    public function test_one_hundred_accounts_sync_independently(): void
    {
        $accounts = collect(range(1, 100))->map(fn ($i) => $this->gmailAccount($this->user, "k{$i}"));
        $accounts->each(fn ($a) => $this->runSync($a));
        $this->arrive('k7', 'x1');
        $accounts->each(fn ($a) => $this->age(120, $a));
        $this->gmailCalls = [];

        $this->artisan('app:sync-mailboxes')->assertSuccessful();

        $this->assertSame(100, count($this->gmailCallsMatching('#GET /history#')), 'one history call per synced account');
        $this->assertSame('1000', $this->state()->history_id, 'the never-synced account got its first cursor');
        $this->assertSame(1, MailNotification::count());
        $this->assertSame(1, MailNotification::where('email_account_id', $accounts[6]->id)->count());
        $this->actingAs($this->user)->getJson('/mail/sync-status')->assertJsonCount(101, 'accounts');
    }

    public function test_the_server_switch_off_stops_the_scheduler_queued_jobs_and_sync_now(): void
    {
        $this->runSync();
        $this->arrive('a', 'n1');
        $this->age(120);
        $this->user->preferences()->create(['sync' => ['enabled' => true, 'seconds' => 30]]); // the user's own setting cannot override it
        config(['mailbox.background_sync' => false]);
        Queue::fake();
        $calls = count($this->gmailCalls);
        $before = $this->state()->only('history_id', 'status', 'last_synced_at');

        $this->artisan('app:sync-mailboxes')->expectsOutputToContain('switched off')->assertSuccessful();
        Queue::assertNothingPushed();

        // A job queued before the switch went off ends before any Gmail request.
        $this->runSync();
        $this->assertSame($calls, count($this->gmailCalls));
        $this->assertEquals($before, $this->state()->only('history_id', 'status', 'last_synced_at'));
        $this->assertSame(0, MailNotification::count());

        $this->actingAs($this->user)->postJson('/mail/sync')->assertStatus(409)->assertJsonPath('reason', 'sync_disabled');
        $this->postJson('/mail/sync', ['failed' => true])->assertStatus(409);
        Queue::assertNothingPushed();

        // Never reported as up to date while switched off, even right after a successful sync.
        $this->getJson('/mail/sync-status')->assertJsonPath('available', false)->assertJsonPath('accounts.0.health', 'connected');
        $this->get('/dashboard')->assertInertia(fn (Assert $page) => $page->where('mailbox.backgroundSync', false));
    }

    public function test_the_switch_is_off_by_default(): void
    {
        $this->assertFalse((bool) env('EMAIL_BACKGROUND_SYNC_ENABLED', false));
        $this->refreshApplication();
        $this->assertFalse(config('mailbox.background_sync'));
    }

    public function test_status_retains_persistent_unread_counts_when_the_application_cache_expires(): void
    {
        $this->account->mailListCaches()->create(['cache_key' => 'labels', 'payload' => ['counts' => ['inbox' => 7]], 'checked_at' => now()]);
        Cache::forget("mailbox:unread:{$this->account->id}");

        $this->actingAs($this->user)->getJson('/mail/sync-status')->assertOk()->assertJsonPath('accounts.0.unread', 7);
        $this->assertCount(0, $this->gmailCalls);
    }

    public function test_database_queue_reservation_outlasts_the_sync_job_timeout(): void
    {
        $this->assertGreaterThan((new SyncMailbox($this->account->id))->timeout, config('queue.connections.database.retry_after'));
    }

    public function test_successful_initialization_clears_a_previous_failure_and_backoff(): void
    {
        $this->account->syncState()->create(['status' => 'error', 'retry_count' => 3, 'last_error' => 'Temporary failure', 'error_reason' => 'temporary']);

        $this->runSync();

        $this->assertSame('idle', $this->state()->status);
        $this->assertSame(0, $this->state()->retry_count);
        $this->assertNull($this->state()->last_error);
        $this->assertNull($this->state()->error_reason);
    }
}
