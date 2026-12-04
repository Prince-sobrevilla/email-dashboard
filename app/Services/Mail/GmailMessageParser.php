<?php

namespace App\Services\Mail;

/**
 * Turns Gmail API message resources into plain arrays. Gmail has already undone the transfer encoding
 * (bodies arrive as base64url of the raw bytes) but not the charset, so text is converted to UTF-8 here.
 * Malformed input never throws: missing or broken parts are skipped and the rest is kept.
 */
class GmailMessageParser
{
    private const MAX_DEPTH = 20;

    private const MAX_PARTS = 500;

    public const ID = '/^[A-Za-z0-9_-]{1,128}$/';

    /** Gmail attachment IDs are far longer than message IDs (often 300-500 chars, base64url). */
    public const ATTACHMENT_ID = '/^[A-Za-z0-9_-]{1,4096}$/';

    /** Headers and labels only (format=metadata). */
    public static function metadata(array $m): array
    {
        $headers = self::headers($m['payload']['headers'] ?? []);
        $contentType = strtolower($headers['content-type'] ?? '');

        return [
            'id' => (string) ($m['id'] ?? ''),
            'threadId' => (string) ($m['threadId'] ?? ''),
            'labelIds' => array_values(array_filter((array) ($m['labelIds'] ?? []), 'is_string')),
            'snippet' => html_entity_decode((string) ($m['snippet'] ?? ''), ENT_QUOTES | ENT_HTML5, 'UTF-8'),
            'historyId' => isset($m['historyId']) ? (string) $m['historyId'] : null,
            'date' => self::date($m['internalDate'] ?? null, $headers['date'] ?? null),
            'subject' => self::text($headers['subject'] ?? ''),
            'from' => self::addresses($headers['from'] ?? '')[0] ?? ['name' => '', 'email' => ''],
            'to' => self::addresses($headers['to'] ?? ''),
            'cc' => self::addresses($headers['cc'] ?? ''),
            // Metadata has no part list; multipart/mixed is how mail with attachments is almost always sent.
            'hasAttachments' => str_starts_with($contentType, 'multipart/mixed') || str_starts_with($contentType, 'multipart/report'),
        ];
    }

    /** Full message (format=full): metadata plus decoded text, HTML, attachments and inline images. */
    public static function full(array $m): array
    {
        $out = self::metadata($m);
        $state = ['text' => [], 'html' => [], 'attachments' => [], 'inline' => [], 'count' => 0];
        if (isset($m['payload']) && is_array($m['payload'])) {
            self::walk($m['payload'], $state, 0, false);
        }

        $out['text'] = implode("\n\n", $state['text']);
        $out['html'] = implode("\n<hr>\n", $state['html']);
        $out['attachments'] = $state['attachments'];
        $out['inline'] = $state['inline'];
        $out['hasAttachments'] = $state['attachments'] !== [];
        $headers = self::headers($m['payload']['headers'] ?? []);
        $out['bcc'] = self::addresses($headers['bcc'] ?? '');
        // Threading headers: angle-bracket IDs only, so nothing else can reach an outgoing header.
        $out['messageIdHeader'] = self::messageIds($headers['message-id'] ?? '')[0] ?? null;
        $out['inReplyTo'] = self::messageIds($headers['in-reply-to'] ?? '')[0] ?? null;
        $out['references'] = self::messageIds($headers['references'] ?? '');

        return $out;
    }

    /** @return list<string> RFC 5322 message IDs ("<id@host>") found in a header, at most 50. */
    public static function messageIds(string $value): array
    {
        preg_match_all('/<[^<>\s"]{1,250}@[^<>\s"]{1,250}>/', $value, $m);

        return array_slice(array_values(array_unique($m[0])), -50);
    }

    private static function walk(array $part, array &$state, int $depth, bool $inAttachedMessage): void
    {
        if ($depth > self::MAX_DEPTH || ++$state['count'] > self::MAX_PARTS) {
            return;
        }

        $mime = strtolower((string) ($part['mimeType'] ?? ''));
        $headers = self::headers($part['headers'] ?? []);
        $filename = self::filename((string) ($part['filename'] ?? ''));
        $disposition = strtolower(trim(explode(';', $headers['content-disposition'] ?? '')[0]));
        $contentId = isset($headers['content-id']) ? trim($headers['content-id'], " <>\t") : null;
        $body = is_array($part['body'] ?? null) ? $part['body'] : [];

        if (str_starts_with($mime, 'multipart/') || ($mime === 'message/rfc822' && ! empty($part['parts']))) {
            foreach ((array) ($part['parts'] ?? []) as $child) {
                if (is_array($child)) {
                    self::walk($child, $state, $depth + 1, $inAttachedMessage || $mime === 'message/rfc822');
                }
            }

            return;
        }

        $isFile = $filename !== '' || $disposition === 'attachment' || isset($body['attachmentId']);
        if (! $isFile && ! $inAttachedMessage && ($mime === 'text/plain' || $mime === 'text/html')) {
            $text = self::decode((string) ($body['data'] ?? ''), self::charset($headers['content-type'] ?? ''));
            $state[$mime === 'text/html' ? 'html' : 'text'][] = $text;

            return;
        }

        if (! $isFile) {
            return;
        }

        $attachmentId = isset($body['attachmentId']) && preg_match(self::ATTACHMENT_ID, (string) $body['attachmentId']) ? (string) $body['attachmentId'] : null;
        $entry = [
            'attachmentId' => $attachmentId,
            'filename' => $filename !== '' ? $filename : 'attachment',
            'mimeType' => preg_match('#^[a-z0-9.+-]+/[a-z0-9.+-]+$#', $mime) ? $mime : 'application/octet-stream',
            'size' => max(0, (int) ($body['size'] ?? 0)),
            'contentId' => $contentId,
        ];

        if ($contentId !== null && str_starts_with($entry['mimeType'], 'image/') && $disposition !== 'attachment') {
            $state['inline'][$contentId] = $entry + ['data' => isset($body['data']) ? self::base64url((string) $body['data']) : null];
        }
        if ($attachmentId !== null) {
            $state['attachments'][] = $entry;
        }
    }

    /** @return array<string, string> lower-cased header name => first value */
    public static function headers(mixed $headers): array
    {
        $out = [];
        foreach ((array) $headers as $h) {
            $name = strtolower((string) ($h['name'] ?? ''));
            if ($name !== '' && ! isset($out[$name])) {
                $out[$name] = (string) ($h['value'] ?? '');
            }
        }

        return $out;
    }

    /** @return list<array{name: string, email: string}> */
    public static function addresses(string $header): array
    {
        $header = self::text($header);
        // Split on commas outside quotes and angle brackets.
        $parts = preg_split('/,(?=(?:[^"]*"[^"]*")*[^"]*$)(?![^<]*>)/', $header) ?: [];
        $out = [];
        foreach (array_slice($parts, 0, 200) as $raw) {
            $raw = trim($raw);
            if ($raw === '') {
                continue;
            }
            if (preg_match('/^(.*)<([^<>]*)>\s*$/s', $raw, $m)) {
                $name = trim(trim($m[1]), "\"' ");
                $email = trim($m[2]);
            } else {
                $name = '';
                $email = trim($raw, "\"' ");
            }
            $email = mb_strtolower(mb_substr($email, 0, 254));
            $out[] = ['name' => mb_substr(str_replace(['\\"', '\\\\'], ['"', '\\'], $name), 0, 200), 'email' => $email];
        }

        return $out;
    }

    public static function filename(string $name): string
    {
        $name = self::text($name);
        // No paths, control characters or quotes: the name only ever becomes a download filename.
        $name = preg_replace('/[\x00-\x1F\x7F"\\\\\/:*?<>|]+/u', '_', $name) ?? '';
        $name = trim($name, " .\t");

        return mb_substr($name, 0, 200);
    }

    public static function base64url(string $data): string
    {
        $decoded = base64_decode(strtr($data, '-_', '+/'), false);

        return $decoded === false ? '' : $decoded;
    }

    private static function decode(string $data, ?string $charset): string
    {
        $bytes = self::base64url($data);
        $charset = $charset ? strtoupper($charset) : 'UTF-8';
        // mbstring also knows transfer encodings and UTF-7; a mail body charset is never one of those.
        if (in_array($charset, ['UTF-7', 'UTF7-IMAP', 'BASE64', 'UUENCODE', 'HTML-ENTITIES', 'HTML', 'QUOTED-PRINTABLE', '7BIT', '8BIT', 'PASS', 'AUTO', 'WCHAR'], true)) {
            $charset = 'UTF-8';
        }
        if ($charset !== 'UTF-8' && $charset !== 'US-ASCII') {
            $converted = in_array($charset, array_map('strtoupper', mb_list_encodings()), true)
                ? @mb_convert_encoding($bytes, 'UTF-8', $charset)
                : @iconv($charset, 'UTF-8//IGNORE', $bytes);
            $bytes = is_string($converted) ? $converted : $bytes;
        }

        return mb_scrub($bytes, 'UTF-8');
    }

    private static function charset(string $contentType): ?string
    {
        return preg_match('/charset\s*=\s*"?([A-Za-z0-9._:-]{1,40})/i', $contentType, $m) ? $m[1] : null;
    }

    /** Decodes any RFC 2047 words Gmail left in place and guarantees valid UTF-8. */
    private static function text(string $value): string
    {
        if (str_contains($value, '=?')) {
            $value = @mb_decode_mimeheader($value);
        }

        return trim(mb_scrub(str_replace(["\r", "\n"], ' ', $value), 'UTF-8'));
    }

    private static function date(mixed $internalDate, ?string $header): ?string
    {
        $ts = is_numeric($internalDate) ? intdiv((int) $internalDate, 1000) : ($header ? strtotime($header) : false);

        // Outside what a TIMESTAMP column holds (bogus Date headers): treat as unknown rather than fail the page.
        return is_int($ts) && $ts > 86_400 && $ts < 2_147_000_000 ? gmdate('Y-m-d\TH:i:s\Z', $ts) : null;
    }
}
