<?php

namespace Tests\Concerns;

use App\Models\EmailAccount;
use App\Models\User;
use GuzzleHttp\Promise\PromiseInterface;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;

/**
 * An in-memory, synthetic Gmail API: reads, label changes, trash, drafts, sending, uploads and batch. Each fake mailbox is selected by the account's
 * access token, so several accounts can be served side by side. Nothing here resembles real mail.
 */
trait FakesGmailMailbox
{
    /** @var array<string, array> mailbox key => ['messages' => [id => resource], 'labels' => [...], 'historyId', 'history', 'fail' => [pattern => [statuses]]] */
    protected array $mailboxes = [];

    /** @var list<string> "KEY METHOD /path?query" of every Gmail request */
    protected array $gmailCalls = [];

    protected const SYSTEM_LABELS = ['INBOX', 'SENT', 'DRAFT', 'SPAM', 'TRASH', 'STARRED', 'UNREAD', 'IMPORTANT', 'CATEGORY_PERSONAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];

    protected const MODIFY = 'https://www.googleapis.com/auth/gmail.modify';

    protected function gmailAccount(?User $user = null, string $key = 'a', array $attributes = [], bool $modify = false): EmailAccount
    {
        $account = EmailAccount::factory()->for($user ?? User::factory()->create())->create($attributes);
        $account->credential()->create([
            'access_token' => "ya29.mailbox-{$key}",
            'refresh_token' => "1//refresh-{$key}",
            'expires_at' => now()->addHour(),
            'scopes' => $modify ? ['openid', self::MODIFY] : ['https://www.googleapis.com/auth/gmail.readonly'],
            'token_type' => 'Bearer',
        ]);
        $this->mailboxes[$key] ??= ['messages' => [], 'labels' => [], 'historyId' => '1000', 'history' => [], 'fail' => [], 'drafts' => [], 'sent' => []];

        return $account;
    }

    /** Adds synthetic messages to a mailbox. Each entry: [id, threadId, labels, overrides]. */
    protected function addMessages(string $key, array $messages): void
    {
        foreach ($messages as [$id, $threadId, $labels, $o]) {
            $this->mailboxes[$key]['messages'][$id] = $this->gmailMessage($id, $threadId, $labels, $o ?? []);
        }
    }

    /** $count inbox messages m001… in separate threads, newest first by id. */
    protected function fillInbox(string $key, int $count, array $labels = ['INBOX', 'CATEGORY_PERSONAL', 'UNREAD']): void
    {
        for ($i = 1; $i <= $count; $i++) {
            $id = sprintf('%s%05x', $key === 'a' ? 'a' : 'b', $i);
            $this->addMessages($key, [[$id, 't'.$id, $labels, ['time' => 1_700_000_000 + $i * 60]]]);
        }
    }

    protected function gmailMessage(string $id, string $threadId, array $labels, array $o = []): array
    {
        $headers = [
            ['name' => 'From', 'value' => $o['from'] ?? 'Synthetic Sender <sender@example.test>'],
            ['name' => 'To', 'value' => $o['to'] ?? 'Test Owner <owner@example.test>'],
            ['name' => 'Subject', 'value' => $o['subject'] ?? "Synthetic subject {$id}"],
            ['name' => 'Date', 'value' => 'Tue, 14 Nov 2023 22:13:20 +0000'],
            ['name' => 'Content-Type', 'value' => $o['contentType'] ?? 'text/plain; charset=UTF-8'],
        ];
        if (isset($o['cc'])) {
            $headers[] = ['name' => 'Cc', 'value' => $o['cc']];
        }
        $payload = $o['payload'] ?? ['mimeType' => 'text/plain', 'body' => ['size' => 10, 'data' => self::b64url($o['text'] ?? "Synthetic body {$id}")]];
        $payload['headers'] = array_merge($headers, $payload['headers'] ?? []);

        return [
            'id' => $id,
            'threadId' => $threadId,
            'labelIds' => $labels,
            'snippet' => $o['snippet'] ?? "Synthetic snippet {$id} &amp; more",
            'historyId' => '900',
            'internalDate' => (string) (($o['time'] ?? 1_700_000_000) * 1000),
            'payload' => $payload,
        ];
    }

    protected static function b64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    /** Makes the next requests matching $pattern (regex on "METHOD path") answer with these statuses in turn. */
    protected function failGmail(string $key, string $pattern, array $statuses, array $body = ['error' => ['code' => 500, 'status' => 'INTERNAL']]): void
    {
        $this->mailboxes[$key]['fail'][$pattern] = ['statuses' => $statuses, 'body' => $body];
    }

    protected function gmailCallsMatching(string $pattern): array
    {
        return array_values(array_filter($this->gmailCalls, fn ($c) => preg_match($pattern, $c)));
    }

    protected function fakeGmail(): void
    {
        Http::preventStrayRequests();
        Http::fake(function (Request $request) {
            $url = $request->url();
            $batch = $url === 'https://gmail.googleapis.com/batch/gmail/v1';
            if (! $batch && ! preg_match('#^https://gmail\.googleapis\.com/(upload/)?gmail/v1/users/me/#', $url)) {
                return Http::response(['error' => 'unexpected request'], 500);
            }
            $key = preg_match('/^Bearer ya29\.mailbox-(\w+)$/', $request->header('Authorization')[0] ?? '', $m) ? $m[1] : null;
            if ($key === null || ! isset($this->mailboxes[$key])) {
                return Http::response(['error' => ['code' => 401, 'status' => 'UNAUTHENTICATED']], 401);
            }
            if ($batch) {
                return $this->gmailBatch($key, $request->body());
            }
            $parts = parse_url($url);
            $path = preg_replace('#^/(upload/)?gmail/v1/users/me/#', '', $parts['path']);
            $query = $this->repeatedQuery($parts['query'] ?? '');
            $this->gmailCalls[] = "{$key} {$request->method()} /{$path}".(isset($parts['query']) ? '?'.$parts['query'] : '');

            foreach ($this->mailboxes[$key]['fail'] as $pattern => $fail) {
                if (preg_match($pattern, "{$request->method()} /{$path}") && $fail['statuses'] !== []) {
                    $status = array_shift($this->mailboxes[$key]['fail'][$pattern]['statuses']);

                    return Http::response($fail['body'], $status);
                }
            }

            return $this->gmailRoute($key, $path, $query, $request->method(), $request->body());
        });
    }

    /** Raw RFC 5322 text from a multipart upload body. */
    protected static function uploadedMime(string $body): string
    {
        $start = strpos($body, "Content-Type: message/rfc822\r\n\r\n");
        $mime = substr($body, $start + strlen("Content-Type: message/rfc822\r\n\r\n"));

        return substr($mime, 0, strrpos($mime, "\r\n--"));
    }

    /** The JSON metadata part of a multipart upload, decoded as Gmail reads it: null unless it is a JSON object. */
    protected static function uploadMeta(string $body): ?object
    {
        if (! preg_match('#Content-Type: application/json; charset=UTF-8\r\n\r\n(.*?)\r\n--#s', $body, $m)) {
            return null;
        }
        $meta = json_decode($m[1]);

        return is_object($meta) ? $meta : null;
    }

    /** Header value from raw MIME (first match, unfolded). */
    protected static function mimeHeader(string $mime, string $name): ?string
    {
        $head = explode("\r\n\r\n", $mime, 2)[0];

        return preg_match('/^'.preg_quote($name, '/').':[ \t]*([^\r\n]*(?:\r\n[ \t][^\r\n]*)*)/mi', $head, $m) ? preg_replace('/\r\n[ \t]+/', ' ', $m[1]) : null;
    }

    /** A stored message resource built from uploaded MIME (headers the app sets, body kept raw for assertions). */
    private function messageFromMime(string $key, string $id, string $threadId, string $mime, array $labels): array
    {
        $headers = [];
        foreach (['From', 'To', 'Cc', 'Bcc', 'Subject', 'In-Reply-To', 'References', 'Message-ID', 'X-Email-Dashboard-Submission', 'X-Email-Dashboard-Draft'] as $name) {
            if (($v = self::mimeHeader($mime, $name)) !== null) {
                $headers[] = ['name' => $name, 'value' => $v];
            }
        }
        $headers[] = ['name' => 'Content-Type', 'value' => 'text/plain; charset=UTF-8'];

        return ['id' => $id, 'threadId' => $threadId, 'labelIds' => $labels, 'snippet' => 'synthetic', 'historyId' => '901',
            'internalDate' => (string) (now()->getTimestamp() * 1000), 'raw' => $mime,
            'payload' => ['mimeType' => 'text/plain', 'headers' => $headers, 'body' => ['data' => self::b64url('Synthetic draft body')]]];
    }

    private function gmailBatch(string $key, string $body)
    {
        preg_match('/^--(\S+)/', $body, $b);
        $out = '';
        foreach (array_slice(explode('--'.$b[1], $body), 1, -1) as $part) {
            preg_match('/Content-ID: <item(\d+)>/', $part, $id);
            preg_match('#GET /gmail/v1/users/me/(\S+)#', $part, $get);
            $this->gmailCalls[] = "{$key} BATCH /{$get[1]}";
            [$path, $q] = array_pad(explode('?', $get[1], 2), 2, '');
            $response = $this->gmailRoute($key, $path, $this->repeatedQuery($q), 'GET', '');
            $response = $response instanceof PromiseInterface ? $response->wait() : $response;
            $out .= "--resp\r\nContent-Type: application/http\r\nContent-ID: <response-item{$id[1]}>\r\n\r\nHTTP/1.1 {$response->getStatusCode()} X\r\nContent-Type: application/json\r\n\r\n{$response->getBody()}\r\n";
        }

        return Http::response($out.'--resp--', 200, ['Content-Type' => 'multipart/mixed; boundary=resp']);
    }

    private function gmailRoute(string $key, string $path, array $query, string $method = 'GET', string $body = '')
    {
        $box = &$this->mailboxes[$key];

        if ($method !== 'GET') {
            return $this->gmailWrite($key, $path, $method, $body);
        }
        if ($path === 'drafts') {
            return Http::response(['drafts' => array_values(array_map(fn ($d, $id) => ['id' => $id, 'message' => ['id' => $d['messageId'], 'threadId' => $d['threadId']]], $box['drafts'], array_keys($box['drafts'])))]);
        }
        if (preg_match('#^drafts/([\w-]+)$#', $path, $m)) {
            $d = $box['drafts'][$m[1]] ?? null;

            return $d ? Http::response(['id' => $m[1], 'message' => $box['messages'][$d['messageId']]]) : Http::response(['error' => ['code' => 404]], 404);
        }

        if ($path === 'profile') {
            return Http::response(['emailAddress' => "owner-{$key}@example.test", 'messagesTotal' => count($box['messages']), 'threadsTotal' => 1, 'historyId' => $box['historyId']]);
        }
        if ($path === 'labels') {
            $user = array_map(fn ($l) => ['id' => $l[0], 'name' => $l[1], 'type' => 'user'], $box['labels']);

            return Http::response(['labels' => [...array_map(fn ($id) => ['id' => $id, 'name' => $id, 'type' => 'system'], self::SYSTEM_LABELS), ...$user]]);
        }
        if (preg_match('#^labels/([\w-]+)$#', $path, $m)) {
            $with = array_filter($box['messages'], fn ($msg) => in_array($m[1], $msg['labelIds'], true));
            $unread = array_filter($with, fn ($msg) => in_array('UNREAD', $msg['labelIds'], true));

            return Http::response([
                'id' => $m[1],
                'messagesTotal' => count($with),
                'messagesUnread' => count($unread),
                'threadsTotal' => count(array_unique(array_column($with, 'threadId'))),
                'threadsUnread' => count(array_unique(array_column($unread, 'threadId'))),
            ]);
        }
        if ($path === 'messages') {
            $labels = $query['labelIds'] ?? [];
            $q = $query['q'][0] ?? null;
            $spamTrash = ($query['includeSpamTrash'][0] ?? '') === 'true';
            $list = array_filter($box['messages'], function ($msg) use ($labels, $q, $spamTrash) {
                if (array_diff($labels, $msg['labelIds']) !== []) {
                    return false;
                }
                if (! $spamTrash && ! array_intersect($labels, ['SPAM', 'TRASH']) && array_intersect($msg['labelIds'], ['SPAM', 'TRASH'])) {
                    return false;
                }
                if (preg_match('/\bbefore:(\d{9,10})\b/', $q ?? '', $cutoff) && (int) $msg['internalDate'] >= (int) $cutoff[1] * 1000) {
                    return false;
                }
                $q = trim(preg_replace('/\bbefore:\d{9,10}\b/', '', $q ?? ''), ' ()');
                foreach (['is:unread' => 'UNREAD', 'is:starred' => 'STARRED'] as $operator => $label) {
                    if (str_contains($q, $operator) && ! in_array($label, $msg['labelIds'], true)) {
                        return false;
                    }
                    $q = trim(str_replace($operator, '', $q));
                }
                if (str_contains($q, 'is:read')) {
                    if (in_array('UNREAD', $msg['labelIds'], true)) {
                        return false;
                    }
                    $q = trim(str_replace('is:read', '', $q));
                }
                if (str_contains($q, 'has:attachment')) {
                    if ($msg['payload']['mimeType'] !== 'multipart/mixed') {
                        return false;
                    }
                    $q = trim(str_replace('has:attachment', '', $q));
                }
                if ($q === '') {
                    return true;
                }
                if ($q !== null && ! str_starts_with($q, 'newer_than:')) {
                    $subject = collect($msg['payload']['headers'])->firstWhere('name', 'Subject')['value'] ?? '';

                    return str_contains(mb_strtolower($subject), mb_strtolower($q)) || str_contains(mb_strtolower($msg['snippet']), mb_strtolower($q));
                }

                return true;
            });
            // 'providerOrder': list in insertion order, like Gmail search results that are not strictly by date (seen live).
            if (empty($box['providerOrder'])) {
                usort($list, fn ($a, $b) => $b['internalDate'] <=> $a['internalDate'] ?: strcmp($b['id'], $a['id']));
            }
            $offset = (int) substr($query['pageToken'][0] ?? 'p0', 1);
            $max = (int) ($query['maxResults'][0] ?? 100);
            $slice = array_slice($list, $offset, $max);

            return Http::response(array_filter([
                'messages' => array_map(fn ($msg) => ['id' => $msg['id'], 'threadId' => $msg['threadId']], $slice),
                'nextPageToken' => $offset + $max < count($list) ? 'p'.($offset + $max) : null,
                'resultSizeEstimate' => count($list),
            ], fn ($v) => $v !== null));
        }
        if (preg_match('#^messages/(\w+)/attachments/([\w-]+)$#', $path, $m)) {
            $data = $box['attachments'][$m[2]] ?? null;

            return $data === null ? Http::response(['error' => ['code' => 404]], 404) : Http::response(['size' => strlen($data), 'data' => self::b64url($data)]);
        }
        if (preg_match('#^messages/(\w+)$#', $path, $m)) {
            $msg = $box['messages'][$m[1]] ?? null;
            if (! $msg) {
                return Http::response(['error' => ['code' => 404]], 404);
            }
            $msg['payload'] = ['mimeType' => $msg['payload']['mimeType'], 'headers' => array_values(array_filter($msg['payload']['headers'], fn ($h) => in_array($h['name'], $query['metadataHeaders'] ?? [], true)))];

            return Http::response($msg);
        }
        if (preg_match('#^threads/(\w+)$#', $path, $m)) {
            $messages = array_values(array_filter($box['messages'], fn ($msg) => $msg['threadId'] === $m[1]));
            usort($messages, fn ($a, $b) => $a['internalDate'] <=> $b['internalDate']);

            return $messages === [] ? Http::response(['error' => ['code' => 404]], 404) : Http::response(['id' => $m[1], 'historyId' => $box['historyId'], 'messages' => $messages]);
        }
        if ($path === 'history') {
            if (! empty($box['historyExpired'])) {
                return Http::response(['error' => ['code' => 404, 'status' => 'NOT_FOUND']], 404);
            }
            // Like Gmail: only records after the requested cursor.
            $after = (int) ($query['startHistoryId'][0] ?? 0);
            $pages = $box['historyPages'] ?? [['history' => array_values(array_filter($box['history'], fn ($r) => (int) $r['id'] > $after)), 'historyId' => $box['historyId']]];
            $index = (int) substr($query['pageToken'][0] ?? 'h0', 1);
            $page = $pages[$index] ?? null;
            if ($page === null) {
                return Http::response(['error' => ['code' => 500, 'status' => 'INTERNAL']], 500);
            }
            if ($index + 1 < count($pages)) {
                $page['nextPageToken'] = 'h'.($index + 1);
            }

            return Http::response($page);
        }

        return Http::response(['error' => 'unexpected request'], 500);
    }

    private function gmailWrite(string $key, string $path, string $method, string $body)
    {
        $box = &$this->mailboxes[$key];
        $json = json_decode($body, true) ?? [];

        if ($path === 'watch') {
            $box['watch'] = $json;

            return Http::response(['historyId' => $box['historyId'], 'expiration' => (string) ((now()->getTimestamp() + 7 * 86400) * 1000)]);
        }
        if (preg_match('#^threads/(\w+)/(modify|trash|untrash)$#', $path, $m)) {
            $ids = array_keys(array_filter($box['messages'], fn ($msg) => $msg['threadId'] === $m[1]));
            if ($ids === []) {
                return Http::response(['error' => ['code' => 404]], 404);
            }
            [$add, $remove] = match ($m[2]) {
                // As Gmail does (seen live, Phase 06B): Trash takes a conversation out of the inbox, and untrash does not put it back.
                'trash' => [['TRASH'], ['INBOX']],
                'untrash' => [[], ['TRASH']],
                default => [$json['addLabelIds'] ?? [], $json['removeLabelIds'] ?? []],
            };
            foreach ($ids as $id) {
                $labels = array_values(array_diff(array_unique([...$box['messages'][$id]['labelIds'], ...$add]), $remove));
                $box['messages'][$id]['labelIds'] = $labels;
            }

            return Http::response(['id' => $m[1], 'messages' => array_map(fn ($id) => ['id' => $id, 'threadId' => $m[1], 'labelIds' => $box['messages'][$id]['labelIds']], $ids)]);
        }
        if ($path === 'drafts' && $method === 'POST' || preg_match('#^drafts/([\w-]+)$#', $path, $m) && $method === 'PUT') {
            $draftId = $m[1] ?? 'r'.(count($box['drafts']) + 1).bin2hex(random_bytes(2));
            if ($method === 'PUT' && ! isset($box['drafts'][$draftId])) {
                return Http::response(['error' => ['code' => 404]], 404);
            }
            // Like Gmail: the metadata part must be a JSON object whose "message" is an object, never a list.
            $meta = self::uploadMeta($body);
            if ($meta === null || (isset($meta->message) && ! is_object($meta->message))) {
                return Http::response(['error' => ['code' => 400, 'status' => 'INVALID_ARGUMENT', 'message' => 'Invalid JSON payload received.']], 400);
            }
            $meta = json_decode(json_encode($meta), true);
            $mime = self::uploadedMime($body);
            $old = $box['drafts'][$draftId] ?? null;
            if ($old) {
                unset($box['messages'][$old['messageId']]);
            }
            $messageId = 'd'.substr(md5($draftId.microtime()), 0, 10);
            $threadId = $meta['message']['threadId'] ?? $old['threadId'] ?? 't'.$messageId;
            $box['messages'][$messageId] = $this->messageFromMime($key, $messageId, $threadId, $mime, ['DRAFT']);
            $box['drafts'][$draftId] = ['messageId' => $messageId, 'threadId' => $threadId, 'raw' => $mime];

            return Http::response(['id' => $draftId, 'message' => ['id' => $messageId, 'threadId' => $threadId, 'labelIds' => ['DRAFT']]]);
        }
        if (preg_match('#^drafts/([\w-]+)$#', $path, $m) && $method === 'DELETE') {
            if (! isset($box['drafts'][$m[1]])) {
                return Http::response(['error' => ['code' => 404]], 404);
            }
            unset($box['messages'][$box['drafts'][$m[1]]['messageId']], $box['drafts'][$m[1]]);

            return Http::response('', 204);
        }
        if ($path === 'drafts/send' || $path === 'messages/send') {
            if ($path === 'drafts/send') {
                $d = $box['drafts'][$json['id'] ?? ''] ?? null;
                if (! $d) {
                    return Http::response(['error' => ['code' => 404]], 404);
                }
                unset($box['drafts'][$json['id']], $box['messages'][$d['messageId']]);
                [$mime, $threadId] = [$d['raw'], $d['threadId']];
            } else {
                $meta = self::uploadMeta($body);
                if ($meta === null) {
                    return Http::response(['error' => ['code' => 400, 'status' => 'INVALID_ARGUMENT']], 400);
                }
                $meta = json_decode(json_encode($meta), true);
                $mime = self::uploadedMime($body);
                $threadId = $meta['threadId'] ?? null;
            }
            $id = 's'.(count($box['sent']) + 1).substr(md5(microtime()), 0, 6);
            $threadId ??= 't'.$id;
            $box['sent'][] = ['id' => $id, 'threadId' => $threadId, 'raw' => $mime];
            $box['messages'][$id] = $this->messageFromMime($key, $id, $threadId, $mime, ['SENT']);

            return Http::response(['id' => $id, 'threadId' => $threadId, 'labelIds' => ['SENT']]);
        }

        return Http::response(['error' => 'unexpected request'], 500);
    }

    /** @return array<string, list<string>> keeps repeated keys (labelIds=A&labelIds=B) */
    private function repeatedQuery(string $query): array
    {
        $out = [];
        foreach (array_filter(explode('&', $query)) as $pair) {
            [$k, $v] = array_pad(explode('=', $pair, 2), 2, '');
            $out[rawurldecode($k)][] = rawurldecode($v);
        }

        return $out;
    }
}
