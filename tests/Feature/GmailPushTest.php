<?php

namespace Tests\Feature;

use App\Jobs\SyncMailbox;
use App\Models\EmailAccount;
use App\Models\User;
use App\Services\Mail\BackgroundSync;
use App\Services\Mail\GmailPush;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

/** Gmail push (docs/CONFIGURATION.md, Gmail push) against faked Google endpoints only: no real Pub/Sub, Gmail or key. */
class GmailPushTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    private const SUB = 'projects/demo-project/subscriptions/gmail-push';

    private EmailAccount $account;

    /** @var list<array> Pub/Sub messages the next pull returns */
    private array $queued = [];

    private array $acked = [];

    protected function setUp(): void
    {
        parent::setUp();
        // A throwaway key made per run (never a real one). The tiny config file lets Windows PHP generate keys too.
        $cnf = tempnam(sys_get_temp_dir(), 'cnf');
        file_put_contents($cnf, "[req]\ndistinguished_name=dn\n[dn]\n");
        openssl_pkey_export(openssl_pkey_new(['private_key_bits' => 2048, 'config' => $cnf]), $pem, null, ['config' => $cnf]);
        $path = tempnam(sys_get_temp_dir(), 'sa');
        file_put_contents($path, json_encode(['type' => 'service_account', 'client_email' => 'puller@demo-project.iam.gserviceaccount.com', 'private_key' => $pem, 'token_uri' => 'https://oauth2.googleapis.com/token']));
        config(['mailbox.background_sync' => true, 'mailbox.push' => ['topic' => 'projects/demo-project/topics/gmail', 'subscription' => self::SUB, 'credentials' => $path]]);

        Http::fake([
            'oauth2.googleapis.com/token' => fn (Request $r) => str_starts_with($r['assertion'] ?? '', 'ey') ? Http::response(['access_token' => 'pubsub-token', 'expires_in' => 3600]) : Http::response([], 400),
            'pubsub.googleapis.com/*' => function (Request $r) {
                $this->assertSame('Bearer pubsub-token', $r->header('Authorization')[0]);
                if (str_ends_with($r->url(), ':acknowledge')) {
                    array_push($this->acked, ...$r['ackIds']);

                    return Http::response([]);
                }
                [$out, $this->queued] = [$this->queued, []];

                return Http::response($out ? ['receivedMessages' => $out] : []);
            },
        ]);
        $this->account = $this->gmailAccount(User::factory()->create(), 'a', ['email' => 'owner-a@example.test']);
        $this->fakeGmail();
    }

    private function notice(string $email, string $ack): void
    {
        $this->queued[] = ['ackId' => $ack, 'message' => ['data' => base64_encode(json_encode(['emailAddress' => $email, 'historyId' => 1005]))]];
    }

    public function test_a_change_notice_queues_a_sync_for_that_account_only_and_is_acknowledged(): void
    {
        Queue::fake();
        $other = $this->gmailAccount(null, 'b', ['email' => 'owner-b@example.test']);
        $this->notice('Owner-A@example.test', 'ack1');
        $this->queued[] = ['ackId' => 'ack2', 'message' => ['data' => base64_encode('not json')]];

        $this->artisan('app:gmail-push', ['--once' => true])->assertSuccessful();

        Queue::assertPushed(SyncMailbox::class, fn ($job) => $job->accountId === $this->account->id);
        Queue::assertNotPushed(SyncMailbox::class, fn ($job) => $job->accountId === $other->id);
        $this->assertSame(['ack1', 'ack2'], $this->acked, 'malformed notices are dropped, not redelivered forever');
        $this->assertCount(0, $this->gmailCallsMatching('#messages#'), 'the listener itself reads no mail');
    }

    public function test_notices_respect_the_switch_the_user_setting_and_backoff(): void
    {
        Queue::fake();
        $this->account->user->preferences()->updateOrCreate([], ['sync' => ['enabled' => false, 'seconds' => 60]]);
        $this->assertSame(0, app(GmailPush::class)->queueSyncs(['owner-a@example.test']));

        $this->account->user->preferences()->update(['sync' => ['enabled' => true, 'seconds' => 60]]);
        $this->account->syncState()->updateOrCreate([], ['status' => 'rate_limited', 'retry_count' => 3, 'last_attempted_at' => now()]);
        $this->assertSame(0, app(GmailPush::class)->queueSyncs(['owner-a@example.test']), 'a throttled account keeps its backoff');

        $this->account->syncState()->update(['status' => 'idle', 'retry_count' => 0]);
        $this->assertSame(1, app(GmailPush::class)->queueSyncs(['owner-a@example.test']));

        config(['mailbox.background_sync' => false]);
        $this->assertFalse(GmailPush::enabled());
        $this->assertSame(0, app(GmailPush::class)->queueSyncs(['owner-a@example.test']));
    }

    public function test_watches_are_registered_and_only_renewed_near_expiry(): void
    {
        $this->assertSame(1, app(GmailPush::class)->renewWatches());
        $this->assertSame('projects/demo-project/topics/gmail', $this->mailboxes['a']['watch']['topicName']);
        $this->assertTrue($this->account->syncState()->first()->watch_expires_at->gt(now()->addDays(6)));

        $this->assertSame(0, app(GmailPush::class)->renewWatches(), 'still valid: no Gmail call');
        $this->assertCount(1, $this->gmailCallsMatching('#POST /watch#'));

        $this->travel(6)->days();
        $this->account->credential()->update(['expires_at' => now()->addHour()]);
        $this->assertSame(1, app(GmailPush::class)->renewWatches());
    }

    public function test_a_controlled_test_registers_and_syncs_one_account_only(): void
    {
        Queue::fake();
        $other = $this->gmailAccount(null, 'b', ['email' => 'owner-b@example.test']);
        $push = app(GmailPush::class);
        $push->only = $this->account->id;

        $this->assertSame(1, $push->renewWatches());
        $this->assertArrayNotHasKey('watch', $this->mailboxes['b']);
        $this->assertSame(1, $push->queueSyncs(['owner-a@example.test', 'owner-b@example.test']));
        Queue::assertNotPushed(SyncMailbox::class, fn ($job) => $job->accountId === $other->id);
    }

    public function test_push_jobs_jump_the_queue_and_scheduled_checks_become_a_fallback(): void
    {
        Queue::fake();
        app(GmailPush::class)->queueSyncs(['owner-a@example.test']);
        Queue::assertPushedOn('push', SyncMailbox::class);

        $this->account->user->preferences()->updateOrCreate([], ['sync' => ['enabled' => true, 'seconds' => 30]]);
        $this->assertSame(BackgroundSync::PUSH_FALLBACK_SECONDS, app(BackgroundSync::class)->waitSeconds($this->account->fresh()));
        config(['mailbox.push.topic' => null]);
        $this->assertSame(30, app(BackgroundSync::class)->waitSeconds($this->account->fresh()));
    }

    public function test_a_watched_account_stays_up_to_date_between_fallback_checks(): void
    {
        $this->account->user->preferences()->updateOrCreate([], ['sync' => ['enabled' => true, 'seconds' => 30]]);
        $this->account->syncState()->updateOrCreate([], ['history_id' => '1000', 'last_synced_at' => now()->subMinutes(5)]);
        $sync = app(BackgroundSync::class);
        $this->assertSame('connected', $sync->health($this->account->fresh()), 'not watched: 30 s interval, 5 min is stale');

        $this->account->syncState()->update(['watch_expires_at' => now()->addDays(6)]);
        $this->assertSame('up_to_date', $sync->health($this->account->fresh()));
    }

    public function test_push_stays_off_without_complete_configuration(): void
    {
        config(['mailbox.push.credentials' => '/missing/key.json']);
        $this->assertFalse(GmailPush::enabled());
        $this->assertSame(0, app(GmailPush::class)->renewWatches());
        $this->artisan('app:gmail-push', ['--once' => true])->assertSuccessful();
        Http::assertNothingSent();
    }
}
