<?php

namespace App\Services\Mail;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailDraft;
use App\Models\EmailSubmission;
use App\Models\User;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Support\Facades\Cache;
use InvalidArgumentException;
use Symfony\Component\Mime\Address;
use Symfony\Component\Mime\Email;
use Symfony\Component\Mime\Header\MailboxListHeader;
use Throwable;

/**
 * Gmail drafts and sending (gmail.modify). The sender is always the account in the URL, already bound to the
 * signed-in user: the browser chooses which of its own accounts sends, never the From address. Bodies are
 * sanitized before they reach Gmail. Drafts live in Gmail; the local row maps the composer's key to the Gmail
 * draft and orders autosaves. Sends are de-duplicated by a submission ID and never retried after an ambiguous
 * failure (docs/EMAIL_COMPOSER.md).
 */
class MailComposerService
{
    public function __construct(
        private GmailProvider $gmail,
        private MailboxService $mailbox,
        private MailHtmlSanitizer $sanitizer,
        private MailUploadService $uploads,
    ) {}

    /**
     * Creates or updates the Gmail draft for this composer. An older revision than the one stored is ignored, so
     * a slow autosave can never overwrite newer content.
     *
     * @return array{status: 'saved'|'stale', revision: int, draftId: ?string}
     */
    public function saveDraft(User $user, EmailAccount $account, array $payload): array
    {
        $this->requireModify($account);

        return $this->locked("mailbox:draft:{$account->id}:{$payload['clientKey']}", function () use ($user, $account, $payload) {
            // client_key and provider IDs are not mass-assignable, so they are set explicitly.
            $draft = $account->drafts()->where('client_key', $payload['clientKey'])->first() ?? (new EmailDraft)->forceFill(['client_key' => $payload['clientKey']]);
            // A composer that was already sent never comes back as a draft (late autosave after Send).
            if ($draft->exists && $draft->sync_status === 'sent') {
                return ['status' => 'stale', 'revision' => $draft->revision, 'draftId' => null];
            }
            if ($draft->exists && $payload['revision'] <= $draft->revision) {
                return ['status' => 'stale', 'revision' => $draft->revision, 'draftId' => $draft->provider_draft_id];
            }
            $this->resolveReply($user, $account, $draft, $payload['source'] ?? null);
            [$mime] = $this->mime($user, $account, $draft, $payload);

            $saved = $draft->provider_draft_id ? $this->gmail->saveDraft($account, $draft->provider_draft_id, $mime, $draft->provider_thread_id) : null;
            // An earlier create got no answer: if Gmail made that draft anyway, update it rather than add a second.
            // This is a lookup, not a retry; the lost request itself is never sent again.
            if ($saved === null && $draft->sync_status === 'uncertain' && ($found = $this->gmail->findDraft($account, $payload['clientKey']))) {
                $saved = $this->gmail->saveDraft($account, $found, $mime, $draft->provider_thread_id);
            }
            // No draft yet, or it was sent or discarded elsewhere: start a new one.
            if ($saved === null) {
                try {
                    $saved = $this->gmail->saveDraft($account, null, $mime, $draft->provider_thread_id);
                } catch (GoogleAuthException $e) {
                    if ($e->reason === 'temporary') {
                        // Timeout or 5xx: Gmail may or may not have created it. Remember that for the next save.
                        $draft->email_account_id = $account->id;
                        $draft->forceFill(['provider_draft_id' => null, 'sync_status' => 'uncertain'])->save();
                    }

                    throw $e;
                }
            }

            $draft->email_account_id = $account->id;
            $draft->forceFill(['provider_draft_id' => $saved['id'], 'revision' => $payload['revision'], 'sync_status' => 'synced'])->save();

            return ['status' => 'saved', 'revision' => $draft->revision, 'draftId' => $draft->provider_draft_id];
        });
    }

    /** Discards the Gmail draft behind this composer, if one was saved. Received or sent mail is never deleted. */
    public function discardDraft(EmailAccount $account, string $clientKey): void
    {
        $this->requireModify($account);
        $this->locked("mailbox:draft:{$account->id}:{$clientKey}", function () use ($account, $clientKey) {
            $draft = $account->drafts()->where('client_key', $clientKey)->first();
            if ($draft?->sync_status === 'sent') {
                return; // already sent: keep the marker so a late autosave cannot recreate it
            }
            if ($draft?->provider_draft_id) {
                $this->gmail->discardDraft($account, $draft->provider_draft_id);
            }
            $draft?->delete();
            Cache::forget("mailbox:counts:{$account->id}");
        });
    }

    /**
     * An existing Gmail draft (a message in Drafts) as composer state, with a stable key for further saves.
     *
     * @return array<string, mixed>|null
     */
    public function openDraft(EmailAccount $account, string $messageOrThreadId): ?array
    {
        $draftId = $this->gmail->draftIdFor($account, $messageOrThreadId);
        $message = $draftId ? $this->gmail->draft($account, $draftId) : null;
        if ($message === null) {
            return null;
        }

        // Caches the conversation, which gives the draft's attachments their download IDs.
        $thread = $this->mailbox->thread($account, $message['threadId'], false);
        $cached = collect($thread['messages'] ?? [])->firstWhere('id', "{$account->id}:{$message['id']}");
        $isReply = $message['inReplyTo'] !== null;

        $draft = $account->drafts()->where('provider_draft_id', $draftId)->first() ?? (new EmailDraft)->forceFill(['provider_draft_id' => $draftId]);
        $draft->email_account_id = $account->id;
        $draft->forceFill([
            'client_key' => $draft->client_key ?? 'g'.bin2hex(random_bytes(12)),
            'provider_thread_id' => $isReply ? $message['threadId'] : null,
            'in_reply_to' => $message['inReplyTo'],
            'reference_ids' => $message['references'] ? implode(' ', $message['references']) : null,
            'sync_status' => 'synced',
        ])->save();

        $html = trim($message['html']) !== '' ? $this->sanitizer->draft($message['html']) : nl2br(e($message['text']), false);

        return [
            'id' => $draft->client_key,
            'revision' => $draft->revision,
            'mode' => $isReply ? 'reply' : 'new',
            'fromAccountId' => (string) $account->id,
            'to' => $message['to'],
            'cc' => $message['cc'],
            'bcc' => $message['bcc'],
            'subject' => $message['subject'],
            'bodyHtml' => $html,
            'plainText' => trim($message['html']) === '',
            'attachments' => array_map(fn ($a) => [...$a, 'id' => 'att:'.$a['id']], $cached['attachments'] ?? []),
            'threadId' => $isReply ? "{$account->id}:{$message['threadId']}" : null,
        ];
    }

    /**
     * Sends once per submission ID. A repeated submission returns the first result; a pending one is refused; an
     * uncertain one is looked up in Sent instead of being sent again.
     *
     * @return array{status: 'sent'|'uncertain', id?: string, threadId?: string}
     */
    public function send(User $user, EmailAccount $account, array $payload, string $submissionId): array
    {
        $this->requireModify($account);
        if ($payload['to'] === [] && $payload['cc'] === [] && $payload['bcc'] === []) {
            throw new InvalidArgumentException('Add at least one recipient.');
        }

        // One send at a time per account: double clicks and second tabs wait, then see the first result. The draft
        // lock (always taken second) keeps an in-flight autosave of this composer from racing the send.
        $clientKey = $payload['clientKey'] ?? null;

        return $this->locked("mailbox:sending:{$account->id}", fn () => $clientKey === null
            ? $this->sendLocked($user, $account, $payload, $submissionId)
            : $this->locked("mailbox:draft:{$account->id}:{$clientKey}", fn () => $this->sendLocked($user, $account, $payload, $submissionId)));
    }

    /** @return array{status: 'sent'|'uncertain', id?: string, threadId?: string} */
    private function sendLocked(User $user, EmailAccount $account, array $payload, string $submissionId): array
    {
        $submission = $account->submissions()->firstOrCreate(['submission_id' => $submissionId], ['status' => 'pending']);
        if (! $submission->wasRecentlyCreated) {
            $result = $this->previous($account, $submission);
            if ($result !== null) {
                return $result;
            }
        }

        $draft = isset($payload['clientKey']) ? $account->drafts()->where('client_key', $payload['clientKey'])->first() : null;
        $draft ??= new EmailDraft;
        try {
            $this->resolveReply($user, $account, $draft, $payload['source'] ?? null);
            [$mime, $uploads] = $this->mime($user, $account, $draft, $payload, $submissionId);
        } catch (Throwable $e) {
            // Nothing reached Gmail, so the same submission may be sent again once the problem is fixed.
            $submission->forceFill(['status' => 'failed'])->save();

            throw $e;
        }

        try {
            if ($draft->exists && $draft->provider_draft_id) {
                // Send the composer's own Gmail draft with its latest content, so no orphan draft is left.
                $saved = $this->gmail->saveDraft($account, $draft->provider_draft_id, $mime, $draft->provider_thread_id);
                $sent = $saved
                    ? $this->gmail->sendMail($account, $saved['id'])
                    : $this->gmail->sendMail($account, null, $mime, $draft->provider_thread_id);
            } else {
                $sent = $this->gmail->sendMail($account, null, $mime, $draft->provider_thread_id);
            }
        } catch (GoogleAuthException $e) {
            $submission->forceFill(['status' => $e->reason === 'send_uncertain' ? 'uncertain' : 'failed'])->save();
            if ($e->reason === 'send_uncertain') {
                return ['status' => 'uncertain'];
            }

            throw $e;
        }

        $submission->forceFill(['status' => 'sent', 'provider_message_id' => $sent['id'], 'provider_thread_id' => $sent['threadId']])->save();
        if (isset($payload['clientKey'])) {
            // Keep a "sent" marker for this composer instead of deleting it (pruned after 30 days).
            $draft->email_account_id = $account->id;
            $draft->forceFill(['client_key' => $payload['clientKey'], 'provider_draft_id' => null, 'sync_status' => 'sent'])->save();
        }
        foreach ($uploads as $id) {
            $this->uploads->delete($user, $id);
        }
        Cache::forget("mailbox:counts:{$account->id}");

        return ['status' => 'sent', 'id' => $sent['id'], 'threadId' => $sent['threadId']];
    }

    /** The outcome of an earlier attempt with the same submission ID, or null when sending may go ahead. */
    private function previous(EmailAccount $account, EmailSubmission $submission): ?array
    {
        if ($submission->status === 'sent') {
            return ['status' => 'sent', 'id' => $submission->provider_message_id, 'threadId' => $submission->provider_thread_id];
        }
        if ($submission->status === 'uncertain' || $submission->status === 'pending') {
            // A pending row outside the lock means the earlier request died mid-send: just as uncertain.
            $found = $this->gmail->findSent($account, $submission->submission_id);
            if ($found) {
                $submission->forceFill(['status' => 'sent', 'provider_message_id' => $found['id'], 'provider_thread_id' => $found['threadId']])->save();

                return ['status' => 'sent', ...$found];
            }
            $submission->forceFill(['status' => 'uncertain'])->save();

            return ['status' => 'uncertain'];
        }
        $submission->forceFill(['status' => 'pending'])->save(); // failed before: Gmail did not accept it, so try again

        return null;
    }

    /**
     * Threading for a reply or forward: the source message must be in one of this user's own accounts. Replies
     * from the same account stay in the conversation; from another account they keep only the reply headers.
     */
    private function resolveReply(User $user, EmailAccount $account, EmailDraft $draft, ?string $source): void
    {
        if ($source === null || $draft->in_reply_to !== null) {
            return;
        }
        [$sourceAccountId, $messageId] = explode(':', $source, 2) + [1 => ''];
        $sourceAccount = $user->emailAccounts()->whereKey((int) $sourceAccountId)->first();
        $message = $sourceAccount?->messages()->where('provider_message_id', $messageId)->with('thread:id,provider_thread_id')->first();
        if (! $message) {
            throw new InvalidArgumentException('The message you are answering is no longer available.');
        }
        $headers = $this->gmail->messageHeaders($sourceAccount, $messageId, ['Message-ID', 'References']);
        $id = GmailMessageParser::messageIds($headers['message-id'] ?? '')[0] ?? null;
        $draft->forceFill([
            'in_reply_to' => $id,
            'reference_ids' => $id ? implode(' ', [...GmailMessageParser::messageIds($headers['references'] ?? ''), $id]) : null,
            'provider_thread_id' => $sourceAccount->is($account) ? $message->thread->provider_thread_id : null,
        ]);
    }

    /**
     * The complete RFC 5322 message. From is the account's own address; recipients are de-duplicated (To, then
     * Cc, then Bcc) and a reply-all never includes the sender. HTML is sanitized and gets a plain-text alternative.
     *
     * @return array{0: string, 1: list<string>} MIME text, upload IDs used
     */
    private function mime(User $user, EmailAccount $account, EmailDraft $draft, array $payload, ?string $submissionId = null): array
    {
        $own = mb_strtolower($account->email);
        $seen = $payload['mode'] === 'replyAll' ? [$own => true] : [];
        $lists = [];
        foreach (['to', 'cc', 'bcc'] as $field) {
            $lists[$field] = [];
            foreach ($payload[$field] as $c) {
                $email = mb_strtolower(trim($c['email']));
                if (isset($seen[$email])) {
                    continue;
                }
                $seen[$email] = true;
                $lists[$field][] = new Address($email, trim(preg_replace('/[\r\n\t]+/', ' ', (string) ($c['name'] ?? ''))));
            }
        }

        $html = $this->sanitizer->draft((string) $payload['html']);
        $text = self::toText($html);
        $email = (new Email)
            ->from(new Address($account->email, (string) ($account->display_name ?? '')))
            ->subject(trim(preg_replace('/[\r\n]+/', ' ', (string) $payload['subject'])));
        $lists['to'] && $email->to(...$lists['to']);
        $lists['cc'] && $email->cc(...$lists['cc']);
        $payload['plainText'] ? $email->text($text) : $email->text($text)->html($html);

        $headers = $email->getHeaders();
        if ($draft->in_reply_to) {
            $headers->addTextHeader('In-Reply-To', $draft->in_reply_to);
            $headers->addTextHeader('References', (string) $draft->reference_ids);
        }
        if ($submissionId) {
            $headers->addTextHeader(GmailProvider::SUBMISSION_HEADER, $submissionId);
        } elseif (isset($payload['clientKey'])) {
            $headers->addTextHeader(GmailProvider::DRAFT_HEADER, $payload['clientKey']);
        }

        $total = 0;
        $uploads = [];
        foreach ($payload['attachments'] as $ref) {
            [$bytes, $name, $type] = $this->attachment($user, $ref, $uploads);
            $total += strlen($bytes);
            if ($total > config('mailbox.outgoing_attachment_max_bytes')) {
                throw new InvalidArgumentException('Attachments exceed Gmail\'s 25 MB limit. Remove some files or share them as links.');
            }
            $email->attach($bytes, $name, $type);
        }

        // Symfony leaves Bcc out of the text it renders; Gmail needs it in the message and removes it on delivery.
        $bcc = $lists['bcc'] ? (new MailboxListHeader('Bcc', $lists['bcc']))->toString()."\r\n" : ''; // encodes non-ASCII names (RFC 2047)

        return [$bcc.$email->toString(), $uploads];
    }

    /** @return array{0: string, 1: string, 2: string} bytes, filename, MIME type */
    private function attachment(User $user, string $ref, array &$uploads): array
    {
        [$kind, $id] = explode(':', $ref, 2) + [1 => ''];
        if ($kind === 'upload' && ($meta = $this->uploads->find($user, $id))) {
            $uploads[] = $id;

            return [$this->uploads->bytes($meta), $meta['filename'], $meta['mimeType']];
        }
        if ($kind === 'att' && ctype_digit($id)) {
            // A file from a received message or an earlier draft, in any of this user's own accounts.
            $attachment = EmailAttachment::query()->whereKey((int) $id)
                ->whereIn('email_account_id', $user->emailAccounts()->select('id'))->first();
            $file = $attachment ? $this->mailbox->attachment($attachment->emailAccount, $attachment) : null;
            if ($file) {
                return [$file['bytes'], $file['filename'] ?: 'attachment', $file['mimeType'] ?: 'application/octet-stream'];
            }
        }

        throw new InvalidArgumentException('An attachment is no longer available. Remove it and attach the file again.');
    }

    /** Plain-text alternative of sanitized HTML. */
    public static function toText(string $html): string
    {
        $text = preg_replace(['#<br\s*/?>#i', '#</(p|div|li|tr|h[1-6]|blockquote)>#i'], ["\n", "\n"], $html);
        $text = html_entity_decode(strip_tags((string) $text), ENT_QUOTES | ENT_HTML5, 'UTF-8');

        return trim((string) preg_replace("/\n{3,}/", "\n\n", $text));
    }

    private function requireModify(EmailAccount $account): void
    {
        if (! $account->canModify()) {
            throw new GoogleAuthException('upgrade_required');
        }
    }

    /**
     * @template T
     *
     * @param  callable(): T  $work
     * @return T
     */
    private function locked(string $key, callable $work): mixed
    {
        try {
            return Cache::lock($key, 120)->block(30, $work);
        } catch (LockTimeoutException) {
            throw new GoogleAuthException('temporary', 'Another save or send for this message is still running. Try again in a moment.');
        }
    }
}
