<?php

namespace App\Services\Mail;

use App\Jobs\SyncMailbox;
use App\Models\EmailAccount;
use App\Models\EmailSyncState;
use App\Models\User;
use App\Models\UserPreference;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;

/**
 * Decides which accounts are due for background sync and reports each account's health (docs/BACKGROUND_SYNC.md).
 * Each account keeps its own cursor, schedule and backoff, so one failing account never holds back the others.
 */
class BackgroundSync
{
    /** Longest wait between attempts for a failing account. */
    public const MAX_BACKOFF_SECONDS = 1800;

    /** A sync still marked running after this long was interrupted (worker stopped or killed). */
    public const STALE_SECONDS = 300;

    /** With Gmail push on, scheduled checks are only the fallback: at most this often per account. */
    public const PUSH_FALLBACK_SECONDS = 600;

    public const HEALTH = ['connected', 'up_to_date', 'syncing', 'rate_limited', 'temporary_error', 'reconnect_required', 'disconnected'];

    /** The server-level safety switch (EMAIL_BACKGROUND_SYNC_ENABLED). Checked again by every job before Gmail. */
    public static function available(): bool
    {
        return (bool) config('mailbox.background_sync');
    }

    /** Accounts whose turn has come. Paused: disconnected, reconnect required, disabled users, sync turned off. */
    public function due(): Collection
    {
        $this->recoverInterrupted();

        return $this->eligible(EmailAccount::query())->filter(fn (EmailAccount $a) => $this->isDue($a))->values();
    }

    /** Queues a sync for every due account. Unique jobs: an account already queued or running is not queued twice. */
    public function dispatchDue(): int
    {
        if (! self::available()) {
            return 0;
        }
        $due = $this->due();
        $due->each(fn (EmailAccount $a) => SyncMailbox::dispatch($a->id));

        return $due->count();
    }

    /** Sync Now: every eligible account of this user at once, ignoring the schedule. `$failedOnly` also clears backoff. */
    public function dispatchFor(User $user, bool $failedOnly = false): int
    {
        if (! self::available()) {
            return 0;
        }
        $this->recoverInterrupted();
        $accounts = $this->eligible($user->emailAccounts()->getQuery(), ignoreSetting: true)
            ->filter(fn (EmailAccount $a) => ! $failedOnly || in_array($a->syncState?->status, ['error', 'rate_limited'], true));
        foreach ($accounts as $a) {
            if ($failedOnly) {
                $a->syncState->forceFill(['retry_count' => 0])->save();
            }
            SyncMailbox::dispatch($a->id);
        }

        return $accounts->count();
    }

    public function isDue(EmailAccount $account): bool
    {
        $state = $account->syncState;
        if (! $state->last_attempted_at) {
            return true;
        }
        if ($state->status === 'syncing') {
            return false;
        }

        return $state->last_attempted_at->lte(now()->subSeconds($this->waitSeconds($account)));
    }

    /** The user's interval; after failures it doubles per failure (at least the throttle time after a rate limit), up to 30 minutes. */
    /** The user's interval, or the push fallback interval when Gmail announces changes itself. */
    public static function interval(int $seconds): int
    {
        return GmailPush::enabled() ? max($seconds, self::PUSH_FALLBACK_SECONDS) : $seconds;
    }

    public function waitSeconds(EmailAccount $account): int
    {
        $seconds = self::interval(UserPreference::resolve($account->user->preferences)['sync']['seconds']);
        $state = $account->syncState;
        if (! $state || $state->retry_count === 0) {
            return $seconds;
        }
        $wait = $seconds * (2 ** min(10, $state->retry_count));
        if ($state->status === 'rate_limited') {
            $wait = max($wait, (int) config('mailbox.throttle_seconds'));
        }

        return min(self::MAX_BACKOFF_SECONDS, $wait);
    }

    /** One of HEALTH. Never "up_to_date" after a failure: a failed run is reported until a run succeeds. */
    public function health(EmailAccount $account): string
    {
        $state = $account->syncState;

        return match (true) {
            $account->status === 'disconnected' => 'disconnected',
            $account->status === 'reauth_required' => 'reconnect_required',
            $state?->status === 'syncing' => 'syncing',
            $state?->status === 'rate_limited' => 'rate_limited',
            $state?->status === 'error' || $account->status === 'error' => 'temporary_error',
            // With background sync switched off nothing keeps the account current, so it is never called up to date.
            self::available() && (bool) $state?->last_synced_at?->gt(now()->subSeconds($this->freshSeconds($account))) => 'up_to_date',
            default => 'connected',
        };
    }

    private function freshSeconds(EmailAccount $account): int
    {
        $sync = UserPreference::resolve($account->user->preferences)['sync'];

        // A push-watched account is current between fallback checks: Gmail announces its changes as they happen.
        $watched = $account->syncState?->watch_expires_at?->isFuture() ?? false;

        return $sync['enabled'] ? ($watched ? self::interval($sync['seconds']) : $sync['seconds']) * 2 + 60 : 900;
    }

    public function eligible($query, bool $ignoreSetting = false): Collection
    {
        return $query->whereIn('email_accounts.status', ['connected', 'error'])
            ->whereHas('user', fn ($q) => $q->where('status', User::STATUS_ACTIVE))
            ->with(['syncState', 'user.preferences'])->orderBy('email_accounts.id')->get()
            ->filter(fn (EmailAccount $a) => $ignoreSetting || UserPreference::resolve($a->user->preferences)['sync']['enabled']);
    }

    /** A worker stopped mid-sync leaves "syncing" and its lock behind; free both so the account is retried. */
    private function recoverInterrupted(): void
    {
        $stale = EmailSyncState::where('status', 'syncing')->where('last_attempted_at', '<', now()->subSeconds(self::STALE_SECONDS))->get();
        foreach ($stale as $state) {
            Cache::lock("mailbox:sync:{$state->email_account_id}")->forceRelease();
            $state->forceFill(['status' => 'error', 'error_reason' => 'interrupted', 'retry_count' => min(65535, $state->retry_count + 1), 'last_error' => 'The last sync was interrupted. It will be retried.'])->save();
        }
    }
}
