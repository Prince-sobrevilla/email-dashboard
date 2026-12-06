<?php

namespace App\Services\Mail;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Services\Google\GoogleOAuthService;
use App\Services\Google\OAuthTokenService;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\PendingRequest;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Sleep;
use InvalidArgumentException;

/**
 * Gmail REST API access. All Google-specific request details stay here; callers get plain arrays. Every request
 * carries a timeout; idempotent requests that hit 429/5xx or Gmail's rate-limit 403s are retried a bounded number
 * of times with exponential backoff. Sending and creating drafts are never retried after an ambiguous failure.
 * Error bodies are never passed on (only Google's reason codes).
 */
class GmailProvider implements EmailProviderInterface
{
    public const API = 'https://gmail.googleapis.com/gmail/v1/';

    public const UPLOAD_API = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/';

    public const BATCH_API = 'https://gmail.googleapis.com/batch/gmail/v1';

    /** Custom header carried by every message this app sends: finds it in Sent when a send result was ambiguous. */
    public const SUBMISSION_HEADER = 'X-Email-Dashboard-Submission';

    /** Random per-composer key on saved drafts, so a draft whose create answer was lost can be found again. */
    public const DRAFT_HEADER = 'X-Email-Dashboard-Draft';

    public const METADATA_HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date', 'Content-Type'];

    private const RETRIES = 2;

    /** Gmail API requests made by this PHP process (performance reporting; reset per request by the controller). */
    public static int $requests = 0;

    public function __construct(private OAuthTokenService $tokens) {}

    public function profile(EmailAccount $account): array
    {
        $response = $this->send($account, fn (PendingRequest $r) => $r->get('users/me/profile'));

        return self::profileFrom($response, $account);
    }

    /** Used while connecting, before anything is stored: checks the fresh token reaches this Gmail mailbox. */
    public function profileWithToken(string $accessToken): array
    {
        try {
            self::$requests++;
            $response = self::client($accessToken)->get('users/me/profile');
        } catch (ConnectionException) {
            throw new GoogleAuthException('temporary');
        }

        return self::profileFrom($response);
    }

    public function listMessages(EmailAccount $account, array $labelIds, ?string $query, ?string $pageToken, int $max, bool $includeSpamTrash = false): array
    {
        $params = ['maxResults' => max(1, min(500, $max))];
        foreach ($labelIds as $id) {
            $params['labelIds'][] = self::id($id);
        }
        if ($query !== null && $query !== '') {
            $params['q'] = mb_substr($query, 0, 1200);
        }
        if ($pageToken !== null && $pageToken !== '') {
            $params['pageToken'] = self::id($pageToken, '/^[A-Za-z0-9_-]{1,512}$/');
        }
        if ($includeSpamTrash) {
            $params['includeSpamTrash'] = 'true';
        }

        $response = $this->send($account, fn (PendingRequest $r) => $r->get('users/me/messages?'.self::query($params)));
        if ($pageToken !== null && $response->status() === 400) {
            throw new GoogleAuthException('cursor_expired', 'Gmail could not continue this page. Refresh to restart pagination.');
        }
        $json = $this->json($response);

        return [
            'messages' => array_values(array_filter(array_map(
                fn ($m) => isset($m['id'], $m['threadId']) ? ['id' => (string) $m['id'], 'threadId' => (string) $m['threadId']] : null,
                (array) ($json['messages'] ?? []),
            ))),
            'nextPageToken' => isset($json['nextPageToken']) ? (string) $json['nextPageToken'] : null,
            'estimate' => (int) ($json['resultSizeEstimate'] ?? 0),
        ];
    }

    /**
     * Headers and labels of many messages, `$concurrency` requests at a time. Messages that still fail after the
     * bounded retries are left out (the caller reports a partial page); a gone message (404) is simply absent.
     *
     * @param  list<string>  $ids
     * @return array<string, array> message id => GmailMessageParser::metadata()
     */
    public function messagesMetadata(EmailAccount $account, array $ids, int $concurrency = 10): array
    {
        $query = self::query(['format' => 'metadata', 'metadataHeaders' => self::METADATA_HEADERS]);
        $paths = [];
        foreach ($ids as $id) {
            $paths[$id] = 'users/me/messages/'.self::id($id).'?'.$query;
        }

        $results = config('mailbox.fetch_mode') === 'batch'
            ? $this->batch($account, $paths, min(50, $concurrency))
            : $this->pool($account, $paths, $concurrency);

        $out = [];
        foreach ($results as $id => $json) {
            $out[$id] = GmailMessageParser::metadata($json);
        }

        return $out;
    }

    /** A whole conversation with bodies (format=full), or null when it no longer exists. */
    public function thread(EmailAccount $account, string $threadId): ?array
    {
        $response = $this->send($account, fn (PendingRequest $r) => $r->get('users/me/threads/'.self::id($threadId).'?format=full'));
        if ($response->status() === 404) {
            return null;
        }
        $json = $this->json($response);

        return [
            'id' => (string) ($json['id'] ?? $threadId),
            'historyId' => isset($json['historyId']) ? (string) $json['historyId'] : null,
            'messages' => array_map(fn ($m) => GmailMessageParser::full((array) $m), (array) ($json['messages'] ?? [])),
        ];
    }

    /** @return list<array{id: string, name: string, type: string}> */
    public function labels(EmailAccount $account): array
    {
        $json = $this->json($this->send($account, fn (PendingRequest $r) => $r->get('users/me/labels')));

        return array_values(array_filter(array_map(fn ($l) => isset($l['id'], $l['name']) && preg_match(GmailMessageParser::ID, (string) $l['id']) ? [
            'id' => (string) $l['id'],
            'name' => mb_substr((string) $l['name'], 0, 191),
            'type' => ($l['type'] ?? 'user') === 'system' ? 'system' : 'user',
        ] : null, (array) ($json['labels'] ?? []))));
    }

    /**
     * Gmail's own counters for the given labels (labels.get), which are exact whatever has been loaded locally.
     *
     * @param  list<string>  $labelIds
     * @return array<string, array{threadsUnread: int, threadsTotal: int, messagesUnread: int, messagesTotal: int}>
     */
    public function labelCounts(EmailAccount $account, array $labelIds, int $concurrency = 10): array
    {
        $paths = [];
        foreach ($labelIds as $id) {
            $paths[$id] = 'users/me/labels/'.self::id($id);
        }

        $out = [];
        foreach ($this->pool($account, $paths, $concurrency) as $id => $json) {
            $out[$id] = [
                'threadsUnread' => (int) ($json['threadsUnread'] ?? 0),
                'threadsTotal' => (int) ($json['threadsTotal'] ?? 0),
                'messagesUnread' => (int) ($json['messagesUnread'] ?? 0),
                'messagesTotal' => (int) ($json['messagesTotal'] ?? 0),
            ];
        }

        return $out;
    }

    /** Raw attachment bytes, or null when Gmail no longer has it. Never stored. */
    public function attachment(EmailAccount $account, string $messageId, string $attachmentId): ?string
    {
        $path = 'users/me/messages/'.self::id($messageId).'/attachments/'.self::id($attachmentId, GmailMessageParser::ATTACHMENT_ID);
        $response = $this->send($account, fn (PendingRequest $r) => $r->timeout(60)->get($path));
        if ($response->status() === 404) {
            return null;
        }

        return GmailMessageParser::base64url((string) ($this->json($response)['data'] ?? ''));
    }

    /**
     * One page of mailbox changes since $startHistoryId, or null when Gmail no longer has that history
     * (404: the ID is too old) and the caller must fall back to a fresh start.
     */
    public function history(EmailAccount $account, string $startHistoryId, ?string $pageToken = null): ?array
    {
        $params = ['startHistoryId' => self::id($startHistoryId, '/^\d{1,30}$/'), 'maxResults' => 500];
        if ($pageToken) {
            $params['pageToken'] = self::id($pageToken, '/^[A-Za-z0-9_-]{1,512}$/');
        }
        $response = $this->send($account, fn (PendingRequest $r) => $r->get('users/me/history?'.self::query($params)));
        if ($response->status() === 404) {
            return null;
        }
        $json = $this->json($response);

        return [
            'history' => (array) ($json['history'] ?? []),
            'historyId' => isset($json['historyId']) ? (string) $json['historyId'] : $startHistoryId,
            'nextPageToken' => isset($json['nextPageToken']) ? (string) $json['nextPageToken'] : null,
        ];
    }

    /**
     * Label changes, trash and untrash for many conversations at once (all idempotent, so throttled or failed
     * requests are retried). Needs gmail.modify.
     *
     * @param  array<string, array{op: 'modify'|'trash'|'untrash', add?: list<string>, remove?: list<string>}>  $ops  thread id => change
     * @return array<string, array{ok: bool, status: int, messages?: list<array{id: string, labelIds: list<string>}>}>
     */
    public function changeThreads(EmailAccount $account, array $ops, int $concurrency = 10): array
    {
        $requests = [];
        foreach ($ops as $threadId => $op) {
            $path = 'users/me/threads/'.self::id((string) $threadId).'/'.$op['op'];
            $body = $op['op'] === 'modify' ? [
                'addLabelIds' => array_map(fn ($l) => self::id($l), $op['add'] ?? []),
                'removeLabelIds' => array_map(fn ($l) => self::id($l), $op['remove'] ?? []),
            ] : null;
            $requests[$threadId] = [$path, $body];
        }

        $out = [];
        foreach ($this->writePool($account, $requests, $concurrency) as $threadId => [$status, $json]) {
            $out[$threadId] = ['ok' => $status >= 200 && $status < 300, 'status' => $status, 'messages' => array_map(fn ($m) => [
                'id' => (string) ($m['id'] ?? ''),
                'labelIds' => array_values(array_filter((array) ($m['labelIds'] ?? []), 'is_string')),
            ], (array) ($json['messages'] ?? []))];
        }

        return $out;
    }

    /**
     * Creates (no draft id) or replaces a Gmail draft with a complete RFC 5322 message. A replaced draft that is
     * gone (sent or discarded elsewhere) returns null. Creating is not retried after an ambiguous failure.
     *
     * @return array{id: string, messageId: string, threadId: string}|null
     */
    public function saveDraft(EmailAccount $account, ?string $draftId, string $mime, ?string $threadId): ?array
    {
        // (object): an empty PHP array would encode as a JSON list, which Gmail refuses with 400 INVALID_ARGUMENT.
        $meta = ['message' => (object) array_filter(['threadId' => $threadId ? self::id($threadId) : null])];
        $path = $draftId ? 'drafts/'.self::id($draftId) : 'drafts';
        $response = $this->send($account, fn (PendingRequest $r) => self::upload($r, $meta, $mime)->send($draftId ? 'PUT' : 'POST', self::UPLOAD_API.$path.'?uploadType=multipart'), write: true, retry: $draftId !== null);
        if ($draftId && $response->status() === 404) {
            return null;
        }
        $json = $this->json($response);

        return ['id' => (string) ($json['id'] ?? ''), 'messageId' => (string) ($json['message']['id'] ?? ''), 'threadId' => (string) ($json['message']['threadId'] ?? '')];
    }

    /** A draft's full message (GmailMessageParser::full plus the Gmail draft id), or null when it is gone. */
    public function draft(EmailAccount $account, string $draftId): ?array
    {
        $response = $this->send($account, fn (PendingRequest $r) => $r->get('users/me/drafts/'.self::id($draftId).'?format=full'));
        if ($response->status() === 404) {
            return null;
        }
        $json = $this->json($response);

        return ['draftId' => (string) ($json['id'] ?? $draftId), ...GmailMessageParser::full((array) ($json['message'] ?? []))];
    }

    /** The Gmail draft ID for a draft message or a conversation with a draft, from the draft list (a few pages at most). */
    public function draftIdFor(EmailAccount $account, string $messageOrThreadId): ?string
    {
        $token = null;
        for ($page = 0; $page < 5; $page++) {
            $params = ['maxResults' => 500] + ($token ? ['pageToken' => self::id($token, '/^[A-Za-z0-9_-]{1,512}$/')] : []);
            $json = $this->json($this->send($account, fn (PendingRequest $r) => $r->get('users/me/drafts?'.self::query($params))));
            foreach ((array) ($json['drafts'] ?? []) as $d) {
                if (in_array($messageOrThreadId, [$d['message']['id'] ?? null, $d['message']['threadId'] ?? null], true) && is_string($d['id'] ?? null)) {
                    return $d['id'];
                }
            }
            if (! ($token = $json['nextPageToken'] ?? null)) {
                return null;
            }
        }

        return null;
    }

    /** Discards a draft (Gmail's own "Discard draft"). Only drafts: messages are never deleted. */
    public function discardDraft(EmailAccount $account, string $draftId): void
    {
        $response = $this->send($account, fn (PendingRequest $r) => $r->delete('users/me/drafts/'.self::id($draftId)), write: true);
        if ($response->status() !== 404) {
            $this->json($response);
        }
    }

    /**
     * Sends a draft or a new message. Never retried: a timeout or 5xx may mean Gmail accepted it, so it raises
     * `send_uncertain` and the caller reconciles with the Sent folder instead of sending again.
     *
     * @return array{id: string, threadId: string}
     */
    public function sendMail(EmailAccount $account, ?string $draftId, ?string $mime = null, ?string $threadId = null): array
    {
        try {
            $response = $draftId
                ? $this->send($account, fn (PendingRequest $r) => $r->timeout(60)->post('users/me/drafts/send', ['id' => self::id($draftId)]), write: true, retry: false)
                : $this->send($account, fn (PendingRequest $r) => self::upload($r->timeout(60), array_filter(['threadId' => $threadId ? self::id($threadId) : null]), (string) $mime)
                    ->post(self::UPLOAD_API.'messages/send?uploadType=multipart'), write: true, retry: false);
        } catch (GoogleAuthException $e) {
            throw $e->reason === 'temporary' ? new GoogleAuthException('send_uncertain', detail: $e->detail) : $e;
        }
        if ($response->serverError()) {
            throw new GoogleAuthException('send_uncertain', detail: 'gmail http '.$response->status());
        }
        $json = $this->json($response);

        return ['id' => (string) ($json['id'] ?? ''), 'threadId' => (string) ($json['threadId'] ?? '')];
    }

    /** Looks for a message this app sent with the given submission ID among recent Sent mail (read-only). */
    public function findSent(EmailAccount $account, string $submissionId): ?array
    {
        return $this->findByHeader($account, 'SENT', self::SUBMISSION_HEADER, $submissionId);
    }

    /**
     * The Gmail draft ID of a draft this app created for the given composer key, among recent drafts (read-only).
     * Used after a create whose answer never arrived, so the next save updates that draft instead of adding a second.
     */
    public function findDraft(EmailAccount $account, string $clientKey): ?string
    {
        $found = $this->findByHeader($account, 'DRAFT', self::DRAFT_HEADER, $clientKey);

        return $found ? $this->draftIdFor($account, $found['id']) : null;
    }

    /** @return array{id: string, threadId: string}|null the newest of 25 recent messages in a label carrying header: value */
    private function findByHeader(EmailAccount $account, string $label, string $header, string $value): ?array
    {
        $page = $this->listMessages($account, [$label], 'newer_than:1d', null, 25);
        $query = self::query(['format' => 'metadata', 'metadataHeaders' => [$header]]);
        $paths = [];
        foreach ($page['messages'] as $m) {
            $paths[$m['id']] = 'users/me/messages/'.self::id($m['id']).'?'.$query;
        }
        foreach ($this->pool($account, $paths, 10) as $id => $json) {
            foreach ((array) ($json['payload']['headers'] ?? []) as $h) {
                if (strcasecmp((string) ($h['name'] ?? ''), $header) === 0 && hash_equals($value, trim((string) ($h['value'] ?? '')))) {
                    return ['id' => (string) $id, 'threadId' => (string) ($json['threadId'] ?? '')];
                }
            }
        }

        return null;
    }

    /** Selected raw headers of one message (lower-cased names), e.g. Message-ID and References for replies. */
    public function messageHeaders(EmailAccount $account, string $messageId, array $names): array
    {
        $response = $this->send($account, fn (PendingRequest $r) => $r->get('users/me/messages/'.self::id($messageId).'?'.self::query(['format' => 'metadata', 'metadataHeaders' => $names])));
        if ($response->status() === 404) {
            return [];
        }
        $out = [];
        foreach ((array) ($this->json($response)['payload']['headers'] ?? []) as $h) {
            $out[strtolower((string) ($h['name'] ?? ''))] = (string) ($h['value'] ?? '');
        }

        return $out;
    }

    /** The mailbox's current history ID: the starting point for incremental sync. */
    /**
     * Asks Gmail to announce this mailbox's changes on a Pub/Sub topic (users.watch). Changes no mail and needs no
     * scope beyond reading. Returns when the registration expires; it is renewed before then.
     */
    public function watch(EmailAccount $account, string $topic): \DateTimeInterface
    {
        $json = $this->json($this->send($account, fn (PendingRequest $r) => $r->post('users/me/watch', ['topicName' => $topic])));
        if (! preg_match('/^\d{1,16}$/', (string) ($json['expiration'] ?? ''))) {
            throw new GoogleAuthException('temporary', detail: 'watch without expiration');
        }

        return now()->setTimestamp(intdiv((int) $json['expiration'], 1000));
    }

    public function currentHistoryId(EmailAccount $account): string
    {
        $id = (string) ($this->json($this->send($account, fn (PendingRequest $r) => $r->get('users/me/profile')))['historyId'] ?? '');
        if (! preg_match('/^\d{1,30}$/', $id)) {
            throw new GoogleAuthException('temporary', detail: 'profile without historyId');
        }

        return $id;
    }

    /**
     * Authenticated Gmail request for one account. On 401 the access token is refreshed once and the request
     * repeated; a second 401 means the authorization is gone. Rate limits and 5xx are retried with backoff.
     *
     * @param  callable(PendingRequest): Response  $call
     */
    public function send(EmailAccount $account, callable $call, bool $write = false, bool $retry = true): Response
    {
        if ($write && ! $account->canModify()) {
            throw new GoogleAuthException('upgrade_required');
        }
        $retries = $retry ? self::RETRIES : 0;
        try {
            $response = $this->withBackoff(fn () => $call(self::client($this->tokens->accessToken($account))), $retries);

            // A 401 is refused before Gmail looks at the request, so repeating it once is safe even for a send.
            if ($response->status() === 401) {
                $response = $this->withBackoff(fn () => $call(self::client($this->tokens->accessToken($account, forceRefresh: true))), $retries);
                if ($response->status() === 401) {
                    $this->tokens->markReconnectRequired($account, GoogleAuthException::MESSAGES['reauth_required']);
                    throw new GoogleAuthException('reauth_required');
                }
            }
        } catch (ConnectionException) {
            throw new GoogleAuthException('temporary', detail: 'gmail connection failed');
        }

        if (self::reason($response) === 'insufficientPermissions') {
            if ($write) {
                // Reading still works: only the stored permission is corrected, so the UI offers the upgrade again.
                $this->dropModifyScope($account);
                throw new GoogleAuthException('upgrade_required');
            }
            $this->tokens->markReconnectRequired($account, 'Gmail permission is missing. Reconnect and keep the Gmail permission checked.');
            throw new GoogleAuthException('insufficient_scope');
        }

        return $response;
    }

    /** @param callable(): Response $attempt */
    private function withBackoff(callable $attempt, int $retries = self::RETRIES): Response
    {
        for ($try = 0; ; $try++) {
            self::$requests++;
            $response = $attempt();
            if (! self::retryable($response) || $try >= $retries) {
                return $response;
            }
            Sleep::for(self::delayMs($response, $try))->milliseconds();
        }
    }

    private function dropModifyScope(EmailAccount $account): void
    {
        $credential = $account->credential;
        if ($credential) {
            $credential->forceFill(['scopes' => array_values(array_diff((array) $credential->scopes, GoogleOAuthService::MODIFY_SCOPES))])->save();
        }
    }

    /** Gmail's multipart upload: JSON metadata plus the raw RFC 5322 message (up to 35 MB, unlike JSON `raw`). */
    private static function upload(PendingRequest $request, array $metadata, string $mime): PendingRequest
    {
        $boundary = 'part_'.bin2hex(random_bytes(12));
        $body = "--{$boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".json_encode((object) $metadata)
            ."\r\n--{$boundary}\r\nContent-Type: message/rfc822\r\n\r\n".$mime."\r\n--{$boundary}--";

        return $request->withBody($body, "multipart/related; boundary={$boundary}");
    }

    /**
     * GETs many paths with bounded concurrency, refreshing the token once on 401 and retrying throttled or failed
     * requests with backoff. Paths that still fail are omitted; 404s are omitted silently.
     *
     * @param  array<string, string>  $paths  key => relative API path
     * @return array<string, array> key => decoded JSON
     */
    private function pool(EmailAccount $account, array $paths, int $concurrency): array
    {
        $out = [];
        foreach ($this->rounds($account, array_map(fn ($p) => [$p, null], $paths), $concurrency, read: true) as $key => [$status, $json]) {
            if ($status >= 200 && $status < 300) {
                $out[$key] = $json;
            }
        }

        return $out;
    }

    /**
     * Idempotent writes (label changes, trash, untrash) with the same bounded concurrency and retries as reads.
     *
     * @param  array<string, array{0: string, 1: ?array}>  $requests  key => [path, JSON body]
     * @return array<string, array{0: int, 1: array}> key => [HTTP status (0 = no answer), decoded JSON]
     */
    private function writePool(EmailAccount $account, array $requests, int $concurrency): array
    {
        if (! $account->canModify()) {
            throw new GoogleAuthException('upgrade_required');
        }

        return $this->rounds($account, $requests, $concurrency, read: false);
    }

    /**
     * Runs requests in chunks of at most the account's current concurrency, one chunk per global lane. Throttled,
     * failed and unanswered requests are retried in later rounds with backoff; a throttled round also halves the
     * account's concurrency for a while (adaptive throttling). A 401 refreshes the token once.
     *
     * @param  array<string, array{0: string, 1: ?array}>  $requests
     * @return array<string, array{0: int, 1: array}>
     */
    private function rounds(EmailAccount $account, array $requests, int $concurrency, bool $read): array
    {
        $out = [];
        $token = $this->tokens->accessToken($account);
        $refreshed = false;
        $paths = $requests;

        for ($round = 0; $paths !== [] && $round <= self::RETRIES + 1; $round++) {
            $retry = [];
            $throttled = false;
            $size = $this->concurrencyFor($account, $concurrency);
            foreach (array_chunk($paths, $size, true) as $chunk) {
                self::$requests += count($chunk);
                $responses = $this->inLane(fn () => Http::pool(fn (Pool $pool) => array_map(function ($key) use ($pool, $chunk, $token, $read) {
                    [$path, $body] = $chunk[$key];
                    $request = $pool->as((string) $key)->baseUrl(self::API)->withToken($token)->acceptJson()->timeout(20)->withOptions(['allow_redirects' => false]);

                    return $read ? $request->get($path) : $request->post($path, $body ?? (object) []);
                }, array_keys($chunk))));
                foreach ($chunk as $key => $request) {
                    $response = $responses[(string) $key] ?? null;
                    if (! $response instanceof Response) {
                        $retry[$key] = $request; // connection failure
                        $out[$key] = [0, []];

                        continue;
                    }
                    $out[$key] = [$response->status(), (array) $response->json()];
                    if ($response->status() === 401 || self::retryable($response)) {
                        $retry[$key] = $request;
                        $throttled = $throttled || $response->status() === 429 || $response->status() === 403;
                        if ($response->status() === 401 && ! $refreshed) {
                            $token = $this->tokens->accessToken($account, forceRefresh: true);
                            $refreshed = true;
                        }
                    } elseif (self::reason($response) === 'insufficientPermissions') {
                        if (! $read) {
                            $this->dropModifyScope($account);
                            throw new GoogleAuthException('upgrade_required');
                        }
                        $this->tokens->markReconnectRequired($account, 'Gmail permission is missing. Reconnect and keep the Gmail permission checked.');
                        throw new GoogleAuthException('insufficient_scope');
                    }
                }
            }
            if ($throttled) {
                $this->throttle($account, $size);
            }
            $paths = $retry;
            if ($paths !== [] && $round < self::RETRIES + 1) {
                Sleep::for(250 * (2 ** $round))->milliseconds();
            }
        }

        return $out;
    }

    /**
     * The same reads through Gmail's batch endpoint: one HTTP request carries up to 50 calls. It saves connection
     * overhead, not quota (every call inside still costs its units). Failed items are retried like pool().
     *
     * @param  array<string, string>  $paths
     * @return array<string, array>
     */
    private function batch(EmailAccount $account, array $paths, int $size): array
    {
        $out = [];
        $token = $this->tokens->accessToken($account);
        $refreshed = false;
        for ($round = 0; $paths !== [] && $round <= self::RETRIES + 1; $round++) {
            $retry = [];
            $throttled = false;
            $size = min($size, $this->concurrencyFor($account, $size));
            foreach (array_chunk($paths, max(1, $size), true) as $chunk) {
                self::$requests += count($chunk);
                $boundary = 'batch_'.bin2hex(random_bytes(8));
                $keys = array_keys($chunk);
                $body = '';
                foreach ($keys as $i => $key) {
                    $body .= "--{$boundary}\r\nContent-Type: application/http\r\nContent-ID: <item{$i}>\r\n\r\nGET /gmail/v1/{$chunk[$key]}\r\nAccept: application/json\r\n\r\n";
                }
                $body .= "--{$boundary}--";
                try {
                    $response = $this->inLane(fn () => Http::withToken($token)->timeout(30)->withOptions(['allow_redirects' => false])->withBody($body, "multipart/mixed; boundary={$boundary}")->post(self::BATCH_API));
                } catch (ConnectionException) {
                    $retry += $chunk;

                    continue;
                }
                if ($response->status() === 401 && ! $refreshed) {
                    $token = $this->tokens->accessToken($account, forceRefresh: true);
                    $refreshed = true;
                }
                $parts = $response->successful() ? self::batchParts($response) : [];
                foreach ($keys as $i => $key) {
                    [$status, $json] = $parts[$i] ?? [0, []];
                    if ($status >= 200 && $status < 300) {
                        $out[$key] = $json;
                    } elseif ($status !== 404) {
                        $retry[$key] = $chunk[$key];
                        $throttled = $throttled || $status === 429 || $status === 403;
                    }
                }
            }
            if ($throttled) {
                $this->throttle($account, $size);
            }
            $paths = $retry;
            if ($paths !== [] && $round < self::RETRIES + 1) {
                Sleep::for(250 * (2 ** $round))->milliseconds();
            }
        }

        return $out;
    }

    /** @return array<int, array{0: int, 1: array}> item index => [status, JSON] from a batch response */
    private static function batchParts(Response $response): array
    {
        if (! preg_match('/boundary="?([^";]+)"?/i', (string) $response->header('Content-Type'), $m)) {
            return [];
        }
        $out = [];
        foreach (explode('--'.$m[1], $response->body()) as $part) {
            if (preg_match('/Content-ID:\s*<response-item(\d+)>/i', $part, $id) && preg_match('#HTTP/[\d.]+\s+(\d{3})#', $part, $status)) {
                $json = strpos($part, '{') !== false ? json_decode(substr($part, strpos($part, '{')), true) : null;
                $out[(int) $id[1]] = [(int) $status[1], is_array($json) ? $json : []];
            }
        }

        return $out;
    }

    /** Requested concurrency, lowered while the account is being throttled by Gmail. */
    private function concurrencyFor(EmailAccount $account, int $requested): int
    {
        $limit = Cache::get("mailbox:throttle:{$account->id}");

        return max(1, $limit ? min($requested, (int) $limit) : $requested);
    }

    private function throttle(EmailAccount $account, int $current): void
    {
        Cache::put("mailbox:throttle:{$account->id}", max((int) config('mailbox.min_concurrency'), intdiv($current, 2)), (int) config('mailbox.throttle_seconds'));
    }

    /**
     * Global limit: at most `global_lanes` chunks of parallel Gmail requests run at once in the whole app, so many
     * accounts or tabs share Gmail fairly (chunks from different requests interleave). Waits up to 10 s for a lane.
     *
     * @template T
     *
     * @param  callable(): T  $work
     * @return T
     */
    private function inLane(callable $work): mixed
    {
        $lanes = max(1, (int) config('mailbox.global_lanes'));
        for ($wait = 0; $wait < 100; $wait++) {
            foreach (Arr::shuffle(range(0, $lanes - 1)) as $lane) {
                $lock = Cache::lock("mailbox:lane:{$lane}", 45);
                if ($lock->get()) {
                    try {
                        return $work();
                    } finally {
                        $lock->release();
                    }
                }
            }
            Sleep::for(100)->milliseconds();
        }

        throw new GoogleAuthException('temporary', 'Many mailbox requests are running right now. Please try again in a moment.', 'no free lane');
    }

    /** Decoded JSON of a successful response; otherwise a safe exception carrying only Google's reason codes. */
    private function json(Response $response): array
    {
        if ($response->successful()) {
            return (array) $response->json();
        }
        $detail = 'gmail http '.$response->status().' '.implode(' ', self::codes($response));
        if (self::retryable($response) || $response->serverError()) {
            throw new GoogleAuthException('temporary', 'Gmail is busy or unreachable right now. Please try again in a moment.', $detail);
        }

        throw new GoogleAuthException('gmail_unavailable', 'Gmail refused this request. Please try again later.', $detail);
    }

    private static function retryable(Response $response): bool
    {
        return in_array($response->status(), [429, 500, 502, 503, 504], true)
            || ($response->status() === 403 && in_array(self::reason($response), ['rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED'], true));
    }

    private static function delayMs(Response $response, int $try): int
    {
        $retryAfter = (int) $response->header('Retry-After');

        return min(4000, max($retryAfter * 1000, 500 * (2 ** $try)) + random_int(0, 100));
    }

    /** Gmail IDs only ever become URL path segments after this check (no path or query injection). */
    public static function id(string $value, string $pattern = GmailMessageParser::ID): string
    {
        if (! preg_match($pattern, $value)) {
            throw new InvalidArgumentException('Invalid provider identifier.');
        }

        return $value;
    }

    /** Gmail wants repeated keys (labelIds=A&labelIds=B), not PHP's labelIds[0]=A. */
    private static function query(array $params): string
    {
        $pairs = [];
        foreach ($params as $key => $value) {
            foreach ((array) $value as $v) {
                $pairs[] = rawurlencode($key).'='.rawurlencode((string) $v);
            }
        }

        return implode('&', $pairs);
    }

    private static function client(string $accessToken): PendingRequest
    {
        return Http::baseUrl(self::API)->withToken($accessToken)->acceptJson()->timeout(20)->withOptions(['allow_redirects' => false]);
    }

    private static function profileFrom(Response $response, ?EmailAccount $account = null): array
    {
        if ($response->status() === 429 || $response->serverError()) {
            throw new GoogleAuthException('temporary');
        }
        if (self::reason($response) === 'insufficientPermissions') {
            throw new GoogleAuthException('insufficient_scope');
        }
        if (! $response->successful() || ! is_string($response->json('emailAddress'))) {
            // Gmail turned off for a Workspace user, Gmail API not enabled for the project, and similar.
            throw new GoogleAuthException('gmail_unavailable', detail: 'gmail http '.$response->status().' '.implode(' ', self::codes($response)));
        }

        $email = mb_strtolower($response->json('emailAddress'));
        if ($account !== null && ! self::sameMailbox($email, $account->email)) {
            throw new GoogleAuthException('identity_invalid');
        }

        return [
            'email' => $email,
            'messagesTotal' => is_int($response->json('messagesTotal')) ? $response->json('messagesTotal') : null,
            'threadsTotal' => is_int($response->json('threadsTotal')) ? $response->json('threadsTotal') : null,
        ];
    }

    /** @return list<string> Google's machine-readable error identifiers, never free text. */
    private static function codes(Response $response): array
    {
        return array_values(array_filter([
            $response->json('error.status'),
            $response->json('error.errors.0.domain'),
            $response->json('error.errors.0.reason'),
            ...array_map(fn ($d) => $d['reason'] ?? null, (array) $response->json('error.details', [])),
        ], fn ($c) => is_string($c) && preg_match('/^[A-Za-z_.]{1,64}$/', $c)));
    }

    /** Google's stable `sub` is the real identity; this cross-check only tolerates Gmail's two domains. */
    public static function sameMailbox(string $a, string $b): bool
    {
        $normalize = fn (string $e) => preg_replace('/@googlemail\.com$/', '@gmail.com', mb_strtolower(trim($e)));

        return $normalize($a) === $normalize($b);
    }

    private static function reason(Response $response): ?string
    {
        if ($response->status() !== 403) {
            return null;
        }
        $reason = $response->json('error.errors.0.reason') ?? $response->json('error.details.0.reason');

        return is_string($reason) ? $reason : null;
    }
}
