<?php

namespace App\Console\Commands;

use App\Services\Mail\GmailPush;
use Illuminate\Console\Command;
use Throwable;

/**
 * Long-running listener for Gmail push (docs/CONFIGURATION.md, Gmail push), started with the queue worker and scheduler. When push is
 * not configured it waits quietly instead of exiting, so `composer dev` (which stops everything if one process ends)
 * keeps running with scheduled sync only.
 */
class ListenGmailPush extends Command
{
    protected $signature = 'app:gmail-push {--once : Pull one batch and stop} {--account= : Controlled test: register and sync only this account ID}';

    protected $description = 'Sync mailboxes as soon as Gmail announces a change (Pub/Sub pull; read-only towards Gmail)';

    public function handle(GmailPush $push): int
    {
        if (! GmailPush::enabled()) {
            $this->warn('Gmail push is off (needs EMAIL_BACKGROUND_SYNC_ENABLED=true and GMAIL_PUSH_*; see docs/CONFIGURATION.md, Gmail push). Scheduled sync only.');
            while (! $this->option('once')) {
                sleep(3600);
            }

            return self::SUCCESS;
        }

        $push->only = $this->option('account') !== null ? (int) $this->option('account') : null;
        $this->line('Watching '.$push->renewWatches().' mailbox(es); listening for Gmail changes.');
        $failures = 0;
        do {
            try {
                $received = $push->pullOnce();
                if ($received > 0) {
                    $this->line(now()->format('H:i:s')." {$received} change notice(s) received; syncing.");
                }
                $failures = 0;
            } catch (Throwable $e) {
                // Messages only: never tokens or addresses. Back off up to a minute; scheduled sync covers the gap.
                $this->error($e->getMessage());
                sleep(min(60, 2 ** min(6, ++$failures)));
            }
        } while (! $this->option('once'));

        return self::SUCCESS;
    }
}
