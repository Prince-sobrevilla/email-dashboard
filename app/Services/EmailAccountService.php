<?php

namespace App\Services;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Models\MailListCache;
use App\Models\User;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Account metadata changes. Every method receives records already resolved through the owning user,
 * and every multi-row change runs in one transaction.
 */
class EmailAccountService
{
    /** Explicit local cleanup: keep credentials, settings, drafts, send markers and the History cursor. */
    public function clearCache(EmailAccount $account): void
    {
        $list = Cache::lock("mailbox:list:{$account->id}", 1800);
        $sync = Cache::lock("mailbox:sync:{$account->id}", 1800);
        if (! $list->get()) {
            throw ValidationException::withMessages(['cache' => 'This account is busy. Try clearing its cache again shortly.']);
        }
        try {
            if (! $sync->get()) {
                throw ValidationException::withMessages(['cache' => 'This account is syncing. Try again shortly.']);
            }
            try {
                DB::transaction(function () use ($account) {
                    $account->threads()->delete();
                    $account->mailListCaches()->delete();
                });
                $this->forgetCache($account);
            } finally {
                $sync->release();
            }
        } finally {
            $list->release();
        }
    }

    private function forgetCache(EmailAccount $account): void
    {
        foreach (['labels', 'counts', 'unread', 'synced'] as $key) {
            Cache::forget("mailbox:{$key}:{$account->id}");
        }
    }

    /** @param array{nickname?: string, color?: string, icon?: string, signature?: ?string} $data */
    public function update(EmailAccount $account, array $data): void
    {
        DB::transaction(function () use ($account, $data) {
            $account->fill(Arr::only($data, ['nickname', 'color', 'icon']))->save();

            if (array_key_exists('signature', $data)) {
                $account->preferences()->updateOrCreate([], ['signature' => $data['signature'] ?? '']);
            }
            if (array_key_exists('notificationsMuted', $data)) {
                $settings = ['notificationsMuted' => (bool) $data['notificationsMuted']] + ($account->preferences->settings ?? []);
                $account->preferences()->updateOrCreate([], ['settings' => $settings]);
            }
        });
    }

    /** @param list<int|string> $ids every account of the user, in the new order */
    public function reorder(User $user, array $ids): void
    {
        DB::transaction(function () use ($user, $ids) {
            $owned = $user->emailAccounts()->lockForUpdate()->pluck('id')->map(fn ($id) => (int) $id)->sort()->values()->all();
            $given = array_map('intval', $ids);
            $sorted = $given;
            sort($sorted);

            if ($sorted !== $owned) {
                throw ValidationException::withMessages(['ids' => 'The new order must list each of your accounts exactly once.']);
            }

            foreach ($given as $position => $id) {
                EmailAccount::query()->whereKey($id)->where('user_id', $user->id)->update(['position' => $position]);
            }
        });
    }

    /** Exactly one default per user: the database enforces it, this keeps the swap atomic. */
    public function makeDefault(EmailAccount $account): void
    {
        DB::transaction(function () use ($account) {
            $statuses = EmailAccount::query()->where('user_id', $account->user_id)->lockForUpdate()->pluck('status', 'id');
            // Checked under the lock, so a concurrent disconnect cannot leave a disconnected default.
            if (! in_array($statuses[$account->id] ?? null, ['connected', 'error'], true)) {
                throw ValidationException::withMessages(['account' => 'Reconnect this account before making it the default.']);
            }
            EmailAccount::query()->where('user_id', $account->user_id)->whereKeyNot($account->id)->update(['is_default' => false]);
            EmailAccount::query()->whereKey($account->id)->update(['is_default' => true]);
        });
    }

    /**
     * Stores a verified Google grant for `$user`. The account is matched by Google's stable `sub`, never
     * by email, so a grant only ever updates the same Google identity. Account row and credentials are
     * written in one transaction: a failure leaves neither behind.
     *
     * @param  array{sub: string, email: string, name: ?string, picture: ?string}  $identity
     * @param  array{access_token: string, refresh_token: ?string, expires_in: int, scopes: list<string>, token_type: string}  $tokens
     * @param  int|null  $reconnectId  the account being reconnected, taken from the server-side OAuth attempt
     * @return array{0: EmailAccount, 1: 'connected'|'reconnected'|'already_connected'}
     */
    public function connectGoogle(User $user, array $identity, array $tokens, ?int $reconnectId = null): array
    {
        try {
            return DB::transaction(fn () => $this->storeGrant($user, $identity, $tokens, $reconnectId), 3);
        } catch (UniqueConstraintViolationException) {
            // Two callbacks for the same new Google account raced; the retry finds the first one's row.
            return DB::transaction(fn () => $this->storeGrant($user, $identity, $tokens, $reconnectId), 3);
        }
    }

    /** Stops using the account: deletes its tokens and cached mail here. Gmail itself is never touched. */
    public function disconnect(EmailAccount $account): void
    {
        DB::transaction(function () use ($account) {
            $account->credential()->delete();
            MailListCache::where('email_account_id', $account->id)->delete();
            // Cached mail cascades from threads (messages, label links, attachments).
            $account->drafts()->delete();
            $account->threads()->delete();
            $account->labels()->delete();
            $account->syncState()->delete();
            $account->forceFill(['status' => 'disconnected', 'status_message' => null, 'last_synced_at' => null, 'is_default' => false])->save();
            $this->ensureDefault($account->user_id);
            $this->forgetCache($account);
        });
    }

    /** Removes the account and everything stored for it; every child table cascades on delete. */
    public function remove(EmailAccount $account): void
    {
        DB::transaction(function () use ($account) {
            $account->delete();
            $this->forgetCache($account);
            $this->ensureDefault($account->user_id);
        });
    }

    private function storeGrant(User $user, array $identity, array $tokens, ?int $reconnectId): array
    {
        // Serializes every account change of this user (parallel callbacks, double clicks) before any gap locks.
        User::query()->whereKey($user->id)->lockForUpdate()->first();

        if ($reconnectId !== null) {
            $account = $user->emailAccounts()->lockForUpdate()->whereKey($reconnectId)->first()
                ?? throw new GoogleAuthException('account_missing');
            // Account substitution guard: the chosen Google identity must be the one being reconnected.
            if ($account->provider !== 'gmail' || ! hash_equals($account->provider_account_id, $identity['sub'])) {
                throw new GoogleAuthException('account_mismatch');
            }
            $outcome = 'reconnected';
        } else {
            $account = $user->emailAccounts()->lockForUpdate()
                ->where('provider', 'gmail')->where('provider_account_id', $identity['sub'])->first();
            $outcome = $account === null ? 'connected' : ($account->status === 'connected' ? 'already_connected' : 'reconnected');
        }

        $refreshToken = $tokens['refresh_token'] ?? $account?->credential()->value('refresh_token');
        if (blank($refreshToken)) {
            // Without offline access the connection would silently stop within the hour.
            throw new GoogleAuthException('exchange_failed', 'Google did not grant offline access. Please try again.');
        }

        if ($account === null) {
            $count = $user->emailAccounts()->count();
            $account = new EmailAccount(['color' => EmailAccount::COLORS[$count % count(EmailAccount::COLORS)]]);
            $account->forceFill([
                'user_id' => $user->id,
                'provider' => 'gmail',
                'provider_account_id' => $identity['sub'],
                'position' => $count === 0 ? 0 : (int) $user->emailAccounts()->max('position') + 1,
            ]);
        }

        $account->forceFill([
            'email' => $identity['email'],
            'display_name' => $identity['name'],
            'avatar_url' => $identity['picture'],
            'status' => 'connected',
            'status_message' => null,
        ])->save();

        $account->credential()->updateOrCreate([], [
            'access_token' => $tokens['access_token'],
            'refresh_token' => $refreshToken,
            'expires_at' => now()->addSeconds($tokens['expires_in']),
            'scopes' => $tokens['scopes'],
            'token_type' => $tokens['token_type'],
        ]);

        $this->ensureDefault($user->id);

        return [$account->refresh(), $outcome];
    }

    /** Keeps one default while any connected account exists: the first connected one in display order. */
    private function ensureDefault(int $userId): void
    {
        $accounts = EmailAccount::query()->where('user_id', $userId);
        if ((clone $accounts)->where('is_default', true)->exists()) {
            return;
        }
        (clone $accounts)->where('status', 'connected')->orderBy('position')->orderBy('id')->first()
            ?->forceFill(['is_default' => true])->save();
    }
}
