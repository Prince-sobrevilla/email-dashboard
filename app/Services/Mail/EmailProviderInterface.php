<?php

namespace App\Services\Mail;

use App\Models\EmailAccount;

/**
 * What the app needs from a mail provider. Gmail is the only implementation; Outlook, Yahoo and IMAP
 * would add their own without changing callers. Read-only: nothing here changes the mailbox (Phase 06 adds that).
 * Label IDs follow Gmail's model (INBOX, SENT, CATEGORY_*, user labels); another provider maps its folders onto them.
 */
interface EmailProviderInterface
{
    /**
     * Confirms the stored credentials still reach the mailbox. Returns only non-content metadata.
     *
     * @return array{email: string, messagesTotal: ?int, threadsTotal: ?int}
     */
    public function profile(EmailAccount $account): array;

    /** @return array{messages: list<array{id: string, threadId: string}>, nextPageToken: ?string, estimate: int} */
    public function listMessages(EmailAccount $account, array $labelIds, ?string $query, ?string $pageToken, int $max, bool $includeSpamTrash = false): array;

    /** @return array<string, array> message id => headers, labels and snippet */
    public function messagesMetadata(EmailAccount $account, array $ids, int $concurrency = 10): array;

    /** A conversation with decoded bodies, attachments and inline parts; null when it no longer exists. */
    public function thread(EmailAccount $account, string $threadId): ?array;

    /** @return list<array{id: string, name: string, type: string}> */
    public function labels(EmailAccount $account): array;

    /** @return array<string, array{threadsUnread: int, threadsTotal: int, messagesUnread: int, messagesTotal: int}> */
    public function labelCounts(EmailAccount $account, array $labelIds, int $concurrency = 10): array;

    /** Raw attachment bytes (never stored), or null when gone. */
    public function attachment(EmailAccount $account, string $messageId, string $attachmentId): ?string;

    /** Changes since a history ID, or null when that ID has expired. */
    public function history(EmailAccount $account, string $startHistoryId, ?string $pageToken = null): ?array;

    public function currentHistoryId(EmailAccount $account): string;
}
