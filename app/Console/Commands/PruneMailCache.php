<?php

namespace App\Console\Commands;

use App\Models\EmailDraft;
use App\Models\EmailMessage;
use App\Models\EmailSubmission;
use App\Models\EmailThread;
use App\Models\MailListCache;
use App\Models\MailNotification;
use App\Services\Mail\MailUploadService;
use Illuminate\Console\Command;

/**
 * Retention for the local Gmail cache (docs/EMAIL_SYNC.md). Deletes only this app's copies; Gmail is never touched.
 */
class PruneMailCache extends Command
{
    protected $signature = 'app:prune-mail-cache';

    protected $description = 'Drop cached email bodies and stale header rows past the retention period (Gmail is not touched)';

    public function handle(MailUploadService $uploads): int
    {
        $bodies = EmailMessage::whereNotNull('body_cached_at')
            ->where('body_cached_at', '<', now()->subDays(config('mailbox.body_retention_days')))
            ->update(['body_text' => null, 'body_html' => null, 'body_cached_at' => null]);

        $rows = EmailMessage::where('updated_at', '<', now()->subDays(config('mailbox.metadata_retention_days')))->delete();
        MailListCache::where('updated_at', '<', now()->subDays(config('mailbox.metadata_retention_days')))->delete();
        $threads = EmailThread::whereDoesntHave('messages')->delete();

        // Phase 06: abandoned composer uploads, and send records once a repeated submission can no longer arrive.
        $files = $uploads->prune();
        $submissions = EmailSubmission::where('updated_at', '<', now()->subDays(30))->delete();
        EmailDraft::where('sync_status', 'sent')->where('updated_at', '<', now()->subDays(30))->delete();
        MailNotification::where('created_at', '<', now()->subDays(30))->delete(); // Phase 08

        $this->info("Cleared {$bodies} cached bodies, removed {$rows} stale messages and {$threads} empty conversations, {$files} old uploads and {$submissions} old send records.");

        return self::SUCCESS;
    }
}
