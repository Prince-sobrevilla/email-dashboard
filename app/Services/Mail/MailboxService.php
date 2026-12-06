<?php

namespace App\Services\Mail;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailLabel;
use App\Models\EmailMessage;
use App\Models\EmailThread;
use App\Models\MailListCache;
use App\Models\MailNotification;
use App\Models\User;
use App\Models\UserPreference;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Read-only Gmail mailbox for one connected account: labels and counters, paged lists, conversations,
 * attachments and history-based cache maintenance. Every query goes through the given account, which the
 * route bound through the signed-in user (ACCOUNT_ISOLATION.md). Gmail is never modified (gmail.readonly).
 */
class MailboxService
{
    public const FOLDERS = ['inbox' => 'INBOX', 'starred' => 'STARRED', 'sent' => 'SENT', 'drafts' => 'DRAFT', 'spam' => 'SPAM', 'trash' => 'TRASH', 'all' => null];

    public const CATEGORIES = ['primary' => 'CATEGORY_PERSONAL', 'promotions' => 'CATEGORY_PROMOTIONS', 'social' => 'CATEGORY_SOCIAL', 'updates' => 'CATEGORY_UPDATES', 'forums' => 'CATEGORY_FORUMS'];

    /** System labels the sidebar and tabs show counters for. */
    private const COUNTED = ['INBOX', 'DRAFT', 'SPAM', 'CATEGORY_PERSONAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];

    /** User labels whose counters are fetched (one request each). */
    private const MAX_COUNTED_USER_LABELS = 50;

    private const INLINE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

    public function __construct(private GmailProvider $gmail, private MailHtmlSanitizer $sanitizer) {}

    /** Unread inbox conversations last read from Gmail (shown on the account rail without a Gmail call). */
    public static function withCachedUnread(Collection $accounts): Collection
    {
        $values = $accounts->isEmpty() ? [] : Cache::many($accounts->map(fn ($a) => "mailbox:unread:{$a->id}")->all());
        $missing = $accounts->filter(fn ($a) => ! isset($values["mailbox:unread:{$a->id}"]))->pluck('id');
        $saved = $missing->isEmpty() ? collect() : MailListCache::whereIn('email_account_id', $missing)->where('cache_key', 'labels')->get()->keyBy('email_account_id');

        return $accounts->each(fn ($a) => $a->unread_count = (int) ($values["mailbox:unread:{$a->id}"] ?? ($saved->get($a->id)?->payload['counts']['inbox'] ?? 0)));
    }

    /**
     * Labels (synced into email_labels) and Gmail's exact counters.
     *
     * @return array{labels: list<array>, counts: array}
     */
    public function labels(EmailAccount $account, bool $fresh = false, bool $unified = false): array
    {
        $saved = MailListCache::where('email_account_id', $account->id)->where('cache_key', 'labels')->first();
        if (! $fresh && $saved?->checked_at?->gt(now()->subMinutes(15))) {
            return $saved->payload;
        }
        if ($fresh) {
            Cache::forget("mailbox:labels:{$account->id}");
            Cache::forget("mailbox:counts:{$account->id}");
        }

        $remote = Cache::remember("mailbox:labels:{$account->id}", config('mailbox.label_cache_seconds'), function () use ($account) {
            $labels = $this->gmail->labels($account);
            $this->storeLabels($account, $labels);

            return $labels;
        });

        $present = array_column($remote, 'id');
        $user = array_values(array_filter($remote, fn ($l) => $l['type'] === 'user'));
        usort($user, fn ($a, $b) => strnatcasecmp($a['name'], $b['name']));

        $counts = Cache::remember("mailbox:counts:{$account->id}", config('mailbox.count_cache_seconds'), function () use ($account, $present, $user, $unified) {
            $ids = [...array_values(array_intersect(self::COUNTED, $present)), ...array_slice(array_column($user, 'id'), 0, self::MAX_COUNTED_USER_LABELS)];

            return $this->gmail->labelCounts($account, $ids, config($unified ? 'mailbox.unified_concurrency' : 'mailbox.concurrency'));
        });

        Cache::put("mailbox:unread:{$account->id}", $counts['INBOX']['threadsUnread'] ?? 0, now()->addDays(7));

        $rows = EmailLabel::where('email_account_id', $account->id)->where('type', 'user')->pluck('id', 'provider_label_id');

        $data = [
            'labels' => array_values(array_filter(array_map(fn ($l) => isset($rows[$l['id']]) ? [
                'id' => (string) $rows[$l['id']],
                'accountId' => (string) $account->id,
                'name' => $l['name'],
                'unread' => $counts[$l['id']]['threadsUnread'] ?? null,
            ] : null, $user))),
            'counts' => [
                'complete' => array_diff(array_intersect(self::COUNTED, $present), array_keys($counts)) === [],
                'inbox' => $counts['INBOX']['threadsUnread'] ?? 0,
                'drafts' => $counts['DRAFT']['messagesTotal'] ?? 0,
                'spam' => $counts['SPAM']['threadsUnread'] ?? 0,
                'categories' => array_map(fn ($id) => $counts[$id]['threadsUnread'] ?? 0, self::CATEGORIES),
                'categoriesEnabled' => in_array('CATEGORY_PERSONAL', $present, true),
            ],
        ];
        if ($data['counts']['complete']) {
            $account->mailListCaches()->updateOrCreate(['cache_key' => 'labels'], ['payload' => $data, 'checked_at' => now()]);
        }

        return $data;
    }

    public function bootstrap(User $user, array $view = ['folder' => 'inbox', 'category' => 'primary', 'unified' => true]): array
    {
        $pages = [];
        $counts = [];
        $health = [];
        $key = $this->pageKey($view, null);
        $accounts = $user->emailAccounts()->where('status', '!=', 'disconnected')->with([
            'syncState', 'mailListCaches' => fn ($query) => $query->whereIn('cache_key', [$key, 'labels']),
        ])->get();
        foreach ($accounts as $account) {
            $saved = $account->mailListCaches->firstWhere('cache_key', $key);
            $pages[(string) $account->id] = $saved ? [...$saved->payload, 'cached' => true] : $this->cached($account, $view);
            $labels = $account->mailListCaches->firstWhere('cache_key', 'labels');
            if ($labels) {
                $counts[(string) $account->id] = $labels->payload['counts'];
            }
            $health[] = ['id' => (string) $account->id, 'status' => $account->last_synced_at ? 'ready' : 'pending'];
        }

        return ['pages' => $pages, 'counts' => $counts, 'health' => $health];
    }

    /**
     * One page of a folder, category, label or Gmail search, newest first, one row per conversation.
     *
     * @param  array{folder?: string, category?: string, label?: ?string, q?: ?string}  $view
     */
    public function list(EmailAccount $account, array $view, ?string $pageToken = null, bool $fresh = false): array
    {
        $lock = Cache::lock("mailbox:list:{$account->id}", 1800);
        if (! $lock->get()) {
            $saved = $account->mailListCaches()->where('cache_key', $this->pageKey($view, $pageToken))->first();
            if ($saved) {
                return [...self::newestFirst($saved->payload), 'sync' => 'busy', 'stale' => true];
            }
            throw new GoogleAuthException('temporary', 'This account is already synchronizing. Cached mail remains available.');
        }
        try {
            return (function () use ($account, $view, $pageToken, $fresh) {
                $key = $this->pageKey($view, $pageToken);
                $saved = MailListCache::where('email_account_id', $account->id)->where('cache_key', $key)->first();
                $payload = $saved ? self::newestFirst($saved->payload) : null; // also orders snapshots saved before the sort existed
                if ($payload) {
                    $account->messages()->whereHas('thread', fn ($q) => $q->whereIn('provider_thread_id', array_map(fn ($row) => explode(':', $row['id'], 2)[1], $payload['threads'])))->update(['updated_at' => now()]);
                }
                if ($saved && ! $fresh && $saved->checked_at?->gt(now()->subSeconds(60)) && ($payload['history'] ?? null) === $account->syncState->history_id) {
                    return [...$payload, 'cached' => true, 'stats' => ['listed' => count($payload['threads']), 'cached' => count($payload['threads']), 'fetched' => 0]];
                }
                try {
                    $sync = $this->syncIfDue($account, $fresh);
                    $history = $account->syncState->history_id;
                    if ($sync === 'busy' && $payload) {
                        return [...$payload, 'sync' => 'busy', 'stale' => true];
                    }
                    if ($payload && ($payload['history'] ?? null) === $history && $sync !== 'busy' && ! preg_match('/\b(newer_than|older_than):/i', $view['q'] ?? '')) {
                        $data = [...$payload, 'sync' => $sync, 'cached' => true, 'lastSyncedAt' => $account->syncState->last_synced_at?->toIso8601String(), 'stats' => ['listed' => count($payload['threads']), 'cached' => count($payload['threads']), 'fetched' => 0]];
                    } else {
                        $data = [...$this->fetchList($account, $view, $pageToken), 'sync' => $sync, 'history' => $history, 'before' => $view['before'] ?? null, 'lastSyncedAt' => now()->toIso8601String()];
                        if ($payload && ($payload['history'] ?? null) !== $history) {
                            $data['counts'] = $this->labels($account, false, true)['counts'];
                        }
                    }
                    if (! $data['partial'] && $sync !== 'busy') {
                        $account->mailListCaches()->updateOrCreate(['cache_key' => $key], ['payload' => $data, 'checked_at' => now()]);
                    }

                    return $data;
                } catch (GoogleAuthException $e) {
                    if (! $payload) {
                        throw $e;
                    }

                    return [...$payload, 'stale' => true, 'error' => $e->getMessage(), 'reason' => $e->reason];
                }
            })();
        } finally {
            $lock->release();
        }
    }

    /**
     * Gmail search results are not always strictly newest-first within a page (measured live: gaps up to ~3.5 h), and
     * the unified merge needs each account's page in order. usort is stable: equal times keep Gmail's order.
     */
    private static function newestFirst(array $page): array
    {
        usort($page['threads'], fn ($a, $b) => strcmp($b['lastMessageAt'], $a['lastMessageAt']));

        return $page;
    }

    private function pageKey(array $view, ?string $token): string
    {
        $query = trim($view['q'] ?? '');
        $label = $query === '' && ! empty($view['label']) ? (int) $view['label'] : null;
        $folder = $query !== '' || $label ? null : ($view['folder'] ?? 'inbox');
        $category = $folder === 'inbox' ? ($view['category'] ?? null) : null;

        return hash('sha256', json_encode([$folder, $category, $label, $query, ! empty($view['unified']), $token, $token ? (int) ($view['before'] ?? 0) : null]));
    }

    /** Local metadata only. Missing views are provisional, never mistaken for a complete provider page. */
    public function cached(EmailAccount $account, array $view): array
    {
        $saved = MailListCache::where('email_account_id', $account->id)->where('cache_key', $this->pageKey($view, null))->first();
        if ($account->status === 'disconnected') {
            return ['threads' => [], 'lastSyncedAt' => null];
        }
        if ($saved) {
            return [...$saved->payload, 'cached' => true];
        }
        if (! empty($view['q'])) {
            return ['threads' => [], 'lastSyncedAt' => null];
        }
        [$labels] = $this->resolveView($account, $view);
        $query = $account->messages()->with(['labels', 'thread']);
        foreach ($labels as $label) {
            $query->whereHas('labels', fn ($q) => $q->where('provider_label_id', $label));
        }
        if (empty($view['label']) && ! in_array($view['folder'] ?? 'inbox', ['spam', 'trash'], true)) {
            $query->whereDoesntHave('labels', fn ($q) => $q->whereIn('provider_label_id', ['SPAM', 'TRASH']));
        }
        $rows = $query->orderByDesc('received_at')->orderByDesc('id')->limit(100)->get()->unique('email_thread_id')->take(50)->map(fn ($m) => $this->row($account, $m))->values()->all();

        return ['threads' => $rows, 'lastSyncedAt' => $account->last_synced_at?->toIso8601String(), 'cached' => true];
    }

    private function fetchList(EmailAccount $account, array $view, ?string $pageToken): array
    {
        $sync = 'recent'; // The outer account lock already checked history.
        [$labelIds, $query, $spamTrash] = $this->resolveView($account, $view);

        if (! empty($view['before'])) {
            $query = ($query !== null && $query !== '' ? '('.$query.') ' : '').'before:'.$view['before'];
        }

        $unified = ! empty($view['unified']);
        $page = $this->gmail->listMessages($account, $labelIds, $query, $pageToken, config($unified ? 'mailbox.unified_page_size' : 'mailbox.page_size'), $spamTrash);
        $ids = array_column($page['messages'], 'id');

        $cached = $account->messages()->whereIn('provider_message_id', $ids)->pluck('provider_message_id')->all();
        $missing = array_values(array_diff($ids, $cached));
        $epoch = $account->mailListCaches()->where('cache_key', 'metadata_epoch')->value('created_at');
        if ($epoch) {
            $missing = array_values(array_unique([...$missing, ...$account->messages()->whereIn('provider_message_id', $ids)->where('updated_at', '<=', $epoch)->pluck('provider_message_id')->all()]));
        }
        $fetched = $missing ? $this->gmail->messagesMetadata($account, $missing, config($unified ? 'mailbox.unified_concurrency' : 'mailbox.concurrency')) : [];
        $this->storeMetadata($account, $fetched);

        $messages = $account->messages()->whereIn('provider_message_id', $ids)
            ->with(['labels:id,provider_label_id,type', 'thread:id,provider_thread_id'])->get()->keyBy('provider_message_id');
        // Last time each row was listed: drives metadata retention (app:prune-mail-cache).
        $account->messages()->whereIn('provider_message_id', array_diff($cached, $missing))->update(['updated_at' => now()]);

        $rows = [];
        foreach ($page['messages'] as $ref) {
            $message = $messages[$ref['id']] ?? null;
            if ($message && ! isset($rows[$ref['threadId']])) {
                $rows[$ref['threadId']] = $this->row($account, $message);
            }
        }

        $now = now();
        $account->forceFill(['last_synced_at' => $now])->save();
        $account->syncState->forceFill(['email_account_id' => $account->id, 'status' => 'idle', 'last_synced_at' => $now, 'last_attempted_at' => $now, 'retry_count' => 0, 'last_error' => null])->save();

        return self::newestFirst([
            'threads' => array_values($rows),
            'nextPageToken' => $page['nextPageToken'],
            'estimate' => $page['estimate'],
            // Some headers could not be fetched even after retries: those rows are missing from this page.
            'partial' => count($fetched) < count($missing),
            'sync' => $sync,
            'stats' => ['listed' => count($ids), 'cached' => count($cached), 'fetched' => count($fetched)],
        ]);
    }

    /** A whole conversation with sanitized bodies, or null when Gmail no longer has it. Never changes read state. */
    public function thread(EmailAccount $account, string $threadId, bool $remoteImages): ?array
    {
        $thread = $this->gmail->thread($account, $threadId);
        if ($thread === null || $thread['messages'] === []) {
            return null;
        }

        $this->storeMetadata($account, array_column($thread['messages'], null, 'id'));
        $stored = $account->messages()->whereIn('provider_message_id', array_column($thread['messages'], 'id'))
            ->with(['labels:id,provider_label_id,type', 'thread:id,provider_thread_id'])->get()->keyBy('provider_message_id');

        $inlineBudget = config('mailbox.inline_images_per_thread');
        $messages = [];
        foreach ($thread['messages'] as $m) {
            $model = $stored[$m['id']] ?? null;
            if (! $model) {
                continue;
            }
            $model->forceFill(['body_text' => $m['text'], 'body_html' => $m['html'], 'body_cached_at' => now(), 'has_attachments' => $m['attachments'] !== []])->save();
            $attachments = $this->storeAttachments($model, $m);

            $html = null;
            $remote = 0;
            if (trim($m['html']) !== '') {
                $rendered = $this->sanitizer->email($m['html'], $remoteImages, $this->inlineImages($account, $m, $inlineBudget));
                [$html, $remote] = [$rendered['html'], $rendered['remoteImages']];
            }

            $messages[] = [
                'id' => "{$account->id}:{$m['id']}",
                'threadId' => "{$account->id}:{$thread['id']}",
                'accountId' => (string) $account->id,
                'from' => $m['from'],
                'to' => $m['to'],
                'cc' => $m['cc'],
                'date' => $m['date'],
                'body' => $m['text'] !== '' ? $m['text'] : ($html === null ? $m['snippet'] : ''),
                'html' => $html,
                'remoteImages' => $remote,
                'attachments' => $attachments,
            ];
        }

        $last = $stored[end($thread['messages'])['id']] ?? $stored->first();
        EmailThread::whereKey($last->email_thread_id)->update(['message_count' => count($thread['messages'])]);

        return [...$this->row($account, $last, $stored->values()), 'messages' => $messages];
    }

    /** @return array{bytes: string, filename: string, mimeType: string}|null */
    public function attachment(EmailAccount $account, EmailAttachment $attachment): ?array
    {
        // Gmail reports each part's size: refuse oversized files before downloading anything.
        if ($attachment->size > config('mailbox.attachment_max_bytes')) {
            return null;
        }
        $message = $account->messages()->whereKey($attachment->email_message_id)->firstOrFail();
        $bytes = $this->gmail->attachment($account, $message->provider_message_id, $attachment->provider_attachment_id);
        if ($bytes === null || strlen($bytes) > config('mailbox.attachment_max_bytes')) {
            return null;
        }

        return ['bytes' => $bytes, 'filename' => $attachment->filename, 'mimeType' => $attachment->mime_type];
    }

    /**
     * Incremental cache maintenance from Gmail's history: label changes, deletions and new messages in cached
     * conversations. The stored cursor moves only after every page was applied, in the same transaction.
     * An expired cursor (404) or too many changes empties this account's cache and starts again from now.
     *
     * @return string started | synced | unchanged | reset | busy
     */
    public function sync(EmailAccount $account): string
    {
        $lock = Cache::lock("mailbox:sync:{$account->id}", 1800);
        if (! $lock->get()) {
            return 'busy'; // another request is syncing this account; its result is used
        }

        $state = $account->syncState;
        $state->forceFill(['email_account_id' => $account->id, 'last_attempted_at' => now(), 'status' => 'syncing'])->save();

        try {
            if (! $state->history_id) {
                $state->forceFill(['history_id' => $this->gmail->currentHistoryId($account), 'status' => 'idle', 'last_synced_at' => now(), 'retry_count' => 0, 'last_error' => null, 'error_reason' => null])->save();

                return 'started';
            }

            $records = [];
            $token = null;
            $latest = $state->history_id;
            $pages = 0;
            do {
                $page = $this->gmail->history($account, $state->history_id, $token);
                if ($page === null) {
                    return $this->reset($account, $state);
                }
                array_push($records, ...$page['history']);
                $latest = $page['historyId'];
                $token = $page['nextPageToken'];
            } while ($token !== null && ++$pages < config('mailbox.max_history_pages'));

            if ($token !== null) {
                return $this->reset($account, $state);
            }

            // Notifications are written with the cursor: a crash before commit repeats both, never one without the other.
            $previous = $state->history_id;
            DB::transaction(function () use ($account, $records, $state, $latest) {
                $this->applyHistory($account, $records);
                $this->notifyNewMail($account, $records);
                $state->forceFill(['history_id' => $latest, 'status' => 'idle', 'last_synced_at' => now(), 'retry_count' => 0, 'last_error' => null, 'error_reason' => null])->save();
            }, 3);

            return $latest === $previous && $records === [] ? 'unchanged' : 'synced';
        } catch (GoogleAuthException $e) {
            $limited = $e->reason === 'temporary' && preg_match('/\b429\b|rateLimit|RATE_LIMIT|no free lane/', (string) $e->detail);
            $state->forceFill([
                'status' => $limited ? 'rate_limited' : 'error',
                'error_reason' => $limited ? 'rate_limited' : $e->reason,
                'retry_count' => min(65535, $state->retry_count + 1),
                'last_error' => $e->getMessage(),
            ])->save();

            throw $e;
        } finally {
            $lock->release();
        }
    }

    /**
     * Background sync (queue worker): history first; when something changed, the dashboard's first page and the
     * counters are refreshed in the encrypted cache, so open tabs and the next visit read them without Gmail calls.
     */
    public function backgroundSync(EmailAccount $account): string
    {
        $result = $this->sync($account);
        if (in_array($result, ['synced', 'reset'], true)) {
            $this->list($account, ['folder' => 'inbox', 'category' => 'primary', 'unified' => true]);
            $this->labels($account, false, true);
        }

        return $result;
    }

    private function syncIfDue(EmailAccount $account, bool $force): string
    {
        // With background sync on, its cursor is trusted for one interval: open tabs add no Gmail calls.
        $sync = UserPreference::resolve($account->user->preferences)['sync'];
        $window = $sync['enabled'] && BackgroundSync::available() ? max(60, BackgroundSync::interval($sync['seconds']) + 30) : 60;
        if (! $force && $account->syncState->last_synced_at?->gt(now()->subSeconds($window))) {
            return 'recent';
        }
        $key = "mailbox:synced:{$account->id}";
        if (! $force && Cache::has($key)) {
            return 'recent';
        }
        $result = $this->sync($account);
        Cache::put($key, true, config('mailbox.sync_interval_seconds'));

        return $result;
    }

    /**
     * New unread inbox mail from this history run becomes notifications for the account's owner. Never at the first
     * sync or after a reset (those runs have no history records), never for mail older than a day (imports, restores),
     * at most once per message (unique key), and none at all when notifications are off or the account is muted.
     */
    private function notifyNewMail(EmailAccount $account, array $records): void
    {
        $prefs = UserPreference::resolve($account->user->preferences);
        if (! $prefs['notifications']['newMail'] || ($account->preferences?->settings['notificationsMuted'] ?? false)) {
            return;
        }
        $skip = ['SENT', 'DRAFT', 'SPAM', 'TRASH', ...($prefs['notifications']['onlyPrimary'] ? ['CATEGORY_SOCIAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'] : [])];
        $ids = [];
        foreach ($records as $record) {
            foreach ((array) ($record['messagesAdded'] ?? []) as $change) {
                $labels = (array) ($change['message']['labelIds'] ?? []);
                if (isset($change['message']['id']) && in_array('INBOX', $labels, true) && in_array('UNREAD', $labels, true) && ! array_intersect($skip, $labels)) {
                    $ids[] = (string) $change['message']['id'];
                }
            }
        }
        if ($ids === []) {
            return;
        }
        $silent = UserPreference::inQuietHours($prefs);
        $now = now();
        $rows = $account->messages()->whereIn('provider_message_id', array_unique($ids))->get(['id', 'provider_message_id', 'received_at'])
            ->filter(fn ($m) => ! $m->received_at || $m->received_at->gt($now->copy()->subDay()))
            ->map(fn ($m) => [
                'user_id' => $account->user_id,
                'email_account_id' => $account->id,
                'email_message_id' => $m->id,
                'message_key' => hash('sha256', $m->provider_message_id),
                'silent' => $silent,
                'created_at' => $now,
                'updated_at' => $now,
            ])->values()->all();
        MailNotification::insertOrIgnore($rows);
    }

    private function reset(EmailAccount $account, $state): string
    {
        $historyId = $this->gmail->currentHistoryId($account);
        DB::transaction(function () use ($account, $state, $historyId) {
            // Cache only: rows are fetched again on demand. Nothing in Gmail changes.
            MailListCache::where('email_account_id', $account->id)->delete();
            $account->mailListCaches()->create(['cache_key' => 'metadata_epoch', 'payload' => ['reset' => true], 'checked_at' => now()]);
            $state->forceFill(['history_id' => $historyId, 'status' => 'idle', 'last_synced_at' => now(), 'retry_count' => 0, 'last_error' => null, 'error_reason' => null])->save();
        }, 3);

        return 'reset';
    }

    private function applyHistory(EmailAccount $account, array $records): void
    {
        $touched = [];
        foreach ($records as $record) {
            foreach (['messagesAdded', 'messagesDeleted', 'labelsAdded', 'labelsRemoved'] as $type) {
                foreach ((array) ($record[$type] ?? []) as $change) {
                    if (isset($change['message']['id'])) {
                        $touched[] = (string) $change['message']['id'];
                    }
                }
            }
        }
        if ($touched === []) {
            return;
        }

        $added = [];
        foreach ($records as $record) {
            foreach (($record['messagesAdded'] ?? []) as $change) {
                if (isset($change['message']['id'])) {
                    $added[] = $change['message']['id'];
                }
            }
        }
        if ($added) {
            $this->storeMetadata($account, $this->gmail->messagesMetadata($account, array_slice(array_unique($added), 0, 100), config('mailbox.unified_concurrency')));
        }
        MailListCache::where('email_account_id', $account->id)->where('cache_key', 'labels')->delete();
        Cache::forget("mailbox:counts:{$account->id}");

        $messages = $account->messages()->whereIn('provider_message_id', array_unique($touched))->with('labels:id,provider_label_id')->get()->keyBy('provider_message_id');
        $labelIds = $this->labelIds($account, $records);

        foreach ($records as $record) {
            foreach ((array) ($record['messagesAdded'] ?? []) as $change) {
                // A new message in a cached conversation: make the reader fetch the conversation again.
                if (isset($change['message']['threadId'])) {
                    $account->threads()->where('provider_thread_id', (string) $change['message']['threadId'])->update(['message_count' => 0]);
                }
            }
            foreach ((array) ($record['messagesDeleted'] ?? []) as $change) {
                $id = (string) ($change['message']['id'] ?? '');
                if (isset($messages[$id])) {
                    $messages[$id]->delete();
                    unset($messages[$id]);
                }
            }
            foreach (['labelsAdded' => true, 'labelsRemoved' => false] as $type => $add) {
                foreach ((array) ($record[$type] ?? []) as $change) {
                    $message = $messages[(string) ($change['message']['id'] ?? '')] ?? null;
                    if (! $message) {
                        continue;
                    }
                    $ids = array_values(array_filter(array_map(fn ($l) => $labelIds[$l] ?? null, (array) ($change['labelIds'] ?? []))));
                    $add
                        ? $message->labels()->syncWithoutDetaching(array_fill_keys($ids, ['email_account_id' => $account->id]))
                        : $message->labels()->detach($ids);
                    $this->refreshFlags($message, isset($change['message']['labelIds']) ? (array) $change['message']['labelIds'] : null);
                }
            }
        }
    }

    /**
     * Applies Gmail's answer to a change (each message's complete label list) to cached rows, and drops the cached
     * counters so the next label load shows Gmail's new numbers. Messages not cached here are skipped.
     *
     * @param  list<array{id: string, labelIds: list<string>}>  $messages
     */
    public function reconcileLabels(EmailAccount $account, array $messages): void
    {
        $messages = array_values(array_filter($messages, fn ($m) => $m['id'] !== ''));
        DB::transaction(function () use ($account, $messages) {
            $labelIds = $this->labelIds($account, array_column($messages, 'labelIds'));
            $cached = $account->messages()->whereIn('provider_message_id', array_column($messages, 'id'))->get()->keyBy('provider_message_id');
            foreach ($messages as $m) {
                if ($model = $cached[$m['id']] ?? null) {
                    $ids = array_values(array_filter(array_map(fn ($l) => $labelIds[$l] ?? null, $m['labelIds'])));
                    $model->labels()->sync(array_fill_keys($ids, ['email_account_id' => $account->id]));
                    $this->refreshFlags($model, $m['labelIds']);
                }
            }
        }, 3);
        Cache::forget("mailbox:counts:{$account->id}");
        MailListCache::where('email_account_id', $account->id)->where('cache_key', '!=', 'metadata_epoch')->delete();
    }

    /** Keeps is_read/is_starred in step with Gmail's UNREAD/STARRED labels. */
    private function refreshFlags(EmailMessage $message, ?array $gmailLabels): void
    {
        $labels = $gmailLabels ?? $message->labels()->pluck('provider_label_id')->all();
        $message->forceFill(['is_read' => ! in_array('UNREAD', $labels, true), 'is_starred' => in_array('STARRED', $labels, true)])->save();
    }

    /** @return array{0: list<string>, 1: ?string, 2: bool} label IDs, Gmail query, include spam and trash */
    private function resolveView(EmailAccount $account, array $view): array
    {
        $query = trim((string) ($view['q'] ?? ''));
        if ($query !== '') {
            // Gmail semantics: a search covers all mail except spam and trash unless it says in:spam / in:trash.
            return [[], $query, (bool) preg_match('/\bin:(spam|trash|anywhere)\b/i', $query)];
        }

        if (! empty($view['label'])) {
            $label = $account->labels()->whereKey($view['label'])->firstOrFail();

            return [[$label->provider_label_id], null, false];
        }

        $folder = $view['folder'] ?? 'inbox';
        $labelId = array_key_exists($folder, self::FOLDERS) ? self::FOLDERS[$folder] : 'INBOX'; // 'all' is null: no label filter
        if ($labelId === 'INBOX' && ! empty($view['category']) && isset(self::CATEGORIES[$view['category']])) {
            $categoryLabel = self::CATEGORIES[$view['category']];
            // Accounts without inbox tabs have no category labels: the whole inbox is "Primary".
            $present = array_column(Cache::get("mailbox:labels:{$account->id}") ?? [], 'id');
            if ($view['category'] !== 'primary' || $present === [] || in_array($categoryLabel, $present, true)) {
                return [['INBOX', $categoryLabel], null, false];
            }
        }

        return [$labelId ? [$labelId] : [], null, in_array($folder, ['spam', 'trash'], true)];
    }

    private function storeLabels(EmailAccount $account, array $labels): void
    {
        DB::transaction(function () use ($account, $labels) {
            foreach ($labels as $l) {
                $row = EmailLabel::firstOrNew(['email_account_id' => $account->id, 'provider_label_id' => $l['id']]);
                $row->forceFill(['email_account_id' => $account->id, 'name' => $l['name'], 'type' => $l['type']])->save();
            }
            // Labels deleted in Gmail disappear here too (cache only; pivot rows cascade).
            $account->labels()->whereNotIn('provider_label_id', array_column($labels, 'id'))->delete();
        }, 3);
    }

    /** @return array<string, int> provider label id => local id, creating rows for labels not seen yet */
    private function labelIds(EmailAccount $account, array $sources): array
    {
        $wanted = [];
        array_walk_recursive($sources, function ($value, $key) use (&$wanted) {
            // labelIds arrays are lists, so their values arrive here with integer keys.
            if (is_int($key) && is_string($value) && preg_match(GmailMessageParser::ID, $value)) {
                $wanted[$value] = true;
            }
        });
        $wanted = array_keys($wanted);
        $known = $account->labels()->whereIn('provider_label_id', $wanted)->pluck('id', 'provider_label_id')->all();

        foreach (array_diff($wanted, array_keys($known)) as $id) {
            $label = new EmailLabel(['provider_label_id' => $id, 'name' => $id, 'type' => preg_match('/^Label_/', $id) ? 'user' : 'system']);
            $label->email_account_id = $account->id;
            try {
                $label->save();
                $known[$id] = $label->id;
            } catch (UniqueConstraintViolationException) {
                $known[$id] = $account->labels()->where('provider_label_id', $id)->value('id');
            }
        }

        return $known;
    }

    /** Upserts headers and labels; safe when two requests store the same messages at once. */
    private function storeMetadata(EmailAccount $account, array $metadata): void
    {
        if ($metadata === []) {
            return;
        }

        for ($attempt = 1; ; $attempt++) {
            try {
                DB::transaction(function () use ($account, $metadata) {
                    $labelIds = $this->labelIds($account, array_column($metadata, 'labelIds'));
                    foreach ($metadata as $m) {
                        if ($m['id'] === '' || $m['threadId'] === '') {
                            continue;
                        }
                        $thread = EmailThread::firstOrNew(['email_account_id' => $account->id, 'provider_thread_id' => $m['threadId']]);
                        $date = $m['date'] ? now()->parse($m['date']) : null;
                        if (! $thread->exists || ($date && (! $thread->last_message_at || $date->gt($thread->last_message_at)))) {
                            $thread->forceFill(['subject' => $m['subject'], 'last_message_at' => $date]);
                        }
                        $thread->email_account_id = $account->id;
                        $thread->save();

                        $message = EmailMessage::firstOrNew(['email_account_id' => $account->id, 'provider_message_id' => $m['id']]);
                        $message->forceFill([
                            'email_account_id' => $account->id,
                            'email_thread_id' => $thread->id,
                            'from_name' => $m['from']['name'],
                            'from_email' => $m['from']['email'],
                            'recipients' => ['to' => $m['to'], 'cc' => $m['cc']],
                            'subject' => $m['subject'],
                            'snippet' => $m['snippet'],
                            'received_at' => $date,
                            'is_read' => ! in_array('UNREAD', $m['labelIds'], true),
                            'is_starred' => in_array('STARRED', $m['labelIds'], true),
                            'has_attachments' => $m['hasAttachments'],
                        ])->save();

                        $ids = array_values(array_filter(array_map(fn ($l) => $labelIds[$l] ?? null, $m['labelIds'])));
                        $message->labels()->sync(array_fill_keys($ids, ['email_account_id' => $account->id]));
                    }
                }, 3);

                return;
            } catch (UniqueConstraintViolationException $e) {
                if ($attempt >= 3) {
                    throw $e;
                }
            }
        }
    }

    /** @return list<array{id: string, filename: string, mimeType: string, size: int}> */
    private function storeAttachments(EmailMessage $message, array $m): array
    {
        $html = $m['html'];
        $files = array_values(array_filter($m['attachments'], fn ($a) => ! ($a['contentId'] && str_contains($html, 'cid:'.$a['contentId']))));

        return DB::transaction(function () use ($message, $files) {
            // Gmail attachment IDs change between fetches but a message's parts do not: rows are updated in place by
            // position, so attachment IDs already on screen (another tab, a refresh) keep working.
            $rows = $message->attachments()->orderBy('id')->lockForUpdate()->get()->values();
            $out = [];
            foreach ($files as $i => $a) {
                $row = $rows[$i] ?? new EmailAttachment;
                $row->forceFill([
                    'provider_attachment_id' => $a['attachmentId'], 'filename' => $a['filename'], 'mime_type' => $a['mimeType'], 'size' => $a['size'],
                    'email_message_id' => $message->id, 'email_account_id' => $message->email_account_id,
                ])->save();
                $out[] = ['id' => (string) $row->id, 'filename' => $a['filename'], 'mimeType' => $a['mimeType'], 'size' => $a['size']];
            }
            $message->attachments()->whereIn('id', $rows->slice(count($files))->pluck('id'))->delete();

            return $out;
        });
    }

    /** @return array<string, string> Content-ID => data: URI, for small images of permitted types only */
    private function inlineImages(EmailAccount $account, array $m, int &$budget): array
    {
        $out = [];
        foreach ($m['inline'] as $cid => $part) {
            if ($budget <= 0 || ! in_array($part['mimeType'], self::INLINE_TYPES, true) || ! str_contains($m['html'], 'cid:'.$cid)) {
                continue;
            }
            $bytes = $part['data'] ?? ($part['attachmentId'] && $part['size'] <= config('mailbox.inline_image_max_bytes')
                ? $this->gmail->attachment($account, $m['id'], $part['attachmentId'])
                : null);
            if ($bytes === null || $bytes === '' || strlen($bytes) > config('mailbox.inline_image_max_bytes')) {
                continue;
            }
            $budget--;
            $out[$cid] = 'data:'.$part['mimeType'].';base64,'.base64_encode($bytes);
        }

        return $out;
    }

    /** The list row shape (MailThread in resources/js/types/mail.ts) for a conversation's newest listed message. */
    private function row(EmailAccount $account, EmailMessage $message, ?Collection $threadMessages = null): array
    {
        $labels = $message->labels->pluck('provider_label_id')->all();
        $folders = array_keys(array_filter(['inbox' => 'INBOX', 'sent' => 'SENT', 'drafts' => 'DRAFT', 'spam' => 'SPAM', 'trash' => 'TRASH'], fn ($l) => in_array($l, $labels, true)));
        $category = array_search(array_values(array_intersect(self::CATEGORIES, $labels))[0] ?? null, self::CATEGORIES, true) ?: null;
        $all = $threadMessages ?? collect([$message]);

        return [
            'id' => "{$account->id}:{$message->thread->provider_thread_id}",
            'accountId' => (string) $account->id,
            'subject' => $message->subject ?: '(no subject)',
            'snippet' => $message->snippet ?? '',
            'participants' => $message->from_name ?: ($message->from_email ?: 'Unknown sender'),
            'from' => ['name' => $message->from_name ?? '', 'email' => $message->from_email ?? ''],
            'lastMessageAt' => $message->received_at?->toIso8601String() ?? '',
            'unread' => $all->contains(fn ($m) => ! $m->is_read),
            'starred' => $all->contains(fn ($m) => $m->is_starred),
            'folders' => $folders,
            'category' => $category,
            'labelIds' => $message->labels->where('type', 'user')->pluck('id')->map(fn ($id) => (string) $id)->values()->all(),
            'hasAttachments' => $all->contains(fn ($m) => $m->has_attachments),
            'messages' => [],
        ];
    }
}
