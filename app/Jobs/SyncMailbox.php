<?php

namespace App\Jobs;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Services\Mail\BackgroundSync;
use App\Services\Mail\GmailProvider;
use App\Services\Mail\MailboxService;
use Illuminate\Contracts\Queue\ShouldBeUniqueUntilProcessing;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Background sync of one account (docs/BACKGROUND_SYNC.md). Carries only the account ID: the owner is read from the
 * account, so a job can never act for another user. Read-only towards Gmail. Not retried by the queue: the scheduler
 * is the retry, with backoff (BackgroundSync::waitSeconds).
 */
class SyncMailbox implements ShouldBeUniqueUntilProcessing, ShouldQueue
{
    use Queueable;

    public int $tries = 1;

    public int $timeout = 240;

    /** At most one waiting per account; released when it starts, so a change announced mid-sync queues one more (Gmail push). */
    public int $uniqueFor = 300;

    public function __construct(public int $accountId) {}

    public function uniqueId(): string
    {
        return (string) $this->accountId;
    }

    public function handle(MailboxService $mailbox): void
    {
        if (! BackgroundSync::available()) {
            // Switched off after this job was queued: it ends here, before any Gmail request.
            Log::info('mailbox.background_sync', ['account' => $this->accountId, 'result' => 'disabled']);

            return;
        }
        $account = EmailAccount::with(['user', 'syncState'])->find($this->accountId);
        if (! $account || ! in_array($account->status, ['connected', 'error'], true) || ! $account->user?->isActive()) {
            return; // removed, paused or reconnect required: nothing to do
        }
        $started = hrtime(true);
        GmailProvider::$requests = 0; // a worker runs many jobs: count this one only
        try {
            $result = $mailbox->backgroundSync($account);
        } catch (GoogleAuthException $e) {
            $result = 'failed:'.$e->reason; // already recorded on the account's sync state
        }
        if (config('mailbox.perf_log')) {
            // Counts and timings only: never addresses, subjects or content.
            Log::info('mailbox.background_sync', ['account' => $account->id, 'result' => $result, 'ms' => round((hrtime(true) - $started) / 1e6), 'gmail_requests' => GmailProvider::$requests]);
        }
    }

    public function failed(?Throwable $e): void
    {
        $state = EmailAccount::find($this->accountId)?->syncState;
        if ($state?->exists) {
            $state->forceFill(['status' => 'error', 'error_reason' => 'temporary', 'retry_count' => min(65535, $state->retry_count + 1), 'last_error' => 'Background sync failed. It will be retried.'])->save();
        }
    }
}
