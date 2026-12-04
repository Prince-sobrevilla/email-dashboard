<?php

namespace App\Console\Commands;

use App\Services\Mail\BackgroundSync;
use Illuminate\Console\Command;

/** Scheduled every 15 seconds: queues a sync for each account whose interval or backoff has passed. */
class SyncMailboxes extends Command
{
    protected $signature = 'app:sync-mailboxes';

    protected $description = 'Queue background Gmail sync for accounts that are due (read-only)';

    public function handle(BackgroundSync $sync): int
    {
        if (! BackgroundSync::available()) {
            $this->warn('Background sync is switched off (EMAIL_BACKGROUND_SYNC_ENABLED=false). Nothing was queued.');

            return self::SUCCESS;
        }
        $this->line('Queued '.$sync->dispatchDue().' account sync(s).');

        return self::SUCCESS;
    }
}
