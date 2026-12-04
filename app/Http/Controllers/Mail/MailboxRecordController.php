<?php

namespace App\Http\Controllers\Mail;

use App\Http\Controllers\Controller;
use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailDraft;
use App\Models\EmailLabel;
use App\Models\EmailMessage;
use App\Models\EmailThread;
use DomainException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * Read and edit cached mailbox records (filled by Gmail sync from Phase 05).
 * Route parameters are bound through the user's own accounts; responses list fields explicitly,
 * never credentials, and never message bodies until the Phase 05 sanitizer exists.
 */
class MailboxRecordController extends Controller
{
    public function thread(EmailThread $thread): JsonResponse
    {
        $thread->load(['messages.labels', 'messages.attachments']);

        return response()->json([
            'id' => $thread->id,
            'accountId' => $thread->email_account_id,
            'subject' => $thread->subject,
            'lastMessageAt' => $thread->last_message_at?->toIso8601String(),
            'messageCount' => $thread->message_count,
            'messages' => $thread->messages->map(fn (EmailMessage $m) => $this->messageData($m)),
        ]);
    }

    public function message(EmailMessage $message): JsonResponse
    {
        return response()->json($this->messageData($message->loadMissing(['labels', 'attachments'])));
    }

    private function messageData(EmailMessage $message): array
    {
        return [
            'id' => $message->id,
            'accountId' => $message->email_account_id,
            'threadId' => $message->email_thread_id,
            'from' => ['name' => $message->from_name, 'email' => $message->from_email],
            'recipients' => $message->recipients,
            'subject' => $message->subject,
            'snippet' => $message->snippet,
            'receivedAt' => $message->received_at?->toIso8601String(),
            'isRead' => $message->is_read,
            'isStarred' => $message->is_starred,
            'labelIds' => $message->labels->pluck('id'),
            'attachments' => $message->attachments->map(fn (EmailAttachment $a) => $this->attachmentData($a)),
        ];
    }

    public function attachLabel(EmailMessage $message, EmailLabel $label): Response|JsonResponse
    {
        try {
            $message->attachLabel($label);
        } catch (DomainException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        return response()->noContent();
    }

    public function detachLabel(EmailMessage $message, EmailLabel $label): Response
    {
        $message->labels()->detach($label->id);

        return response()->noContent();
    }

    public function draft(EmailDraft $draft): JsonResponse
    {
        return response()->json($this->draftData($draft));
    }

    public function updateDraft(Request $request, EmailDraft $draft): JsonResponse
    {
        $data = $request->validate([
            'subject' => ['nullable', 'string', 'max:998'],
            'body_html' => ['nullable', 'string', 'max:500000'],
            'recipients' => ['nullable', 'array:to,cc,bcc'],
            'recipients.*' => ['array', 'max:100'],
            'recipients.*.*.name' => ['nullable', 'string', 'max:255'],
            'recipients.*.*.email' => ['required', 'email', 'max:255'],
        ]);

        $draft->fill($data);
        $draft->sync_status = 'local';
        $draft->save();

        return response()->json($this->draftData($draft));
    }

    /** Removes the local copy only; nothing is deleted in Gmail. */
    public function destroyDraft(EmailDraft $draft): Response
    {
        $draft->delete();

        return response()->noContent();
    }

    public function attachment(EmailAttachment $attachment): JsonResponse
    {
        return response()->json($this->attachmentData($attachment));
    }

    public function syncState(EmailAccount $account): JsonResponse
    {
        $state = $account->syncState;

        return response()->json([
            'accountId' => $account->id,
            'status' => $state->status,
            'lastSyncedAt' => $state->last_synced_at?->toIso8601String(),
            'lastAttemptedAt' => $state->last_attempted_at?->toIso8601String(),
            'retryCount' => $state->retry_count,
            'lastError' => $state->last_error,
        ]);
    }

    private function draftData(EmailDraft $draft): array
    {
        return [
            'id' => $draft->id,
            'accountId' => $draft->email_account_id,
            'recipients' => $draft->recipients,
            'subject' => $draft->subject,
            'bodyHtml' => $draft->body_html,
            'syncStatus' => $draft->sync_status,
            'updatedAt' => $draft->updated_at?->toIso8601String(),
        ];
    }

    private function attachmentData(EmailAttachment $a): array
    {
        return ['id' => $a->id, 'messageId' => $a->email_message_id, 'filename' => $a->filename, 'mimeType' => $a->mime_type, 'size' => $a->size];
    }
}
