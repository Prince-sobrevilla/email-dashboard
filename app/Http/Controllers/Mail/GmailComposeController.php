<?php

namespace App\Http\Controllers\Mail;

use App\Exceptions\GoogleAuthException;
use App\Http\Controllers\Controller;
use App\Models\EmailAccount;
use App\Services\Mail\GmailMessageParser;
use App\Services\Mail\MailboxActionService;
use App\Services\Mail\MailComposerService;
use App\Services\Mail\MailUploadService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Log;
use InvalidArgumentException;

/**
 * Phase 06: changes to Gmail (gmail.modify). `{account}` is bound through the signed-in user's own accounts, so
 * nobody can act on, or send from, another user's mailbox. Logs carry IDs, counts and timings, never content.
 */
class GmailComposeController extends Controller
{
    private const ADDRESS = ['required', 'string', 'max:254', 'email:rfc', 'not_regex:/[\r\n<>,;"]/'];

    public function __construct(
        private MailboxActionService $actions,
        private MailComposerService $composer,
        private MailUploadService $uploads,
    ) {}

    public function actions(Request $request, EmailAccount $account): JsonResponse
    {
        $data = $request->validate([
            'threadIds' => ['required', 'array', 'min:1', 'max:'.config('mailbox.max_bulk')],
            'threadIds.*' => ['string', 'regex:'.GmailMessageParser::ID],
            'action' => ['required', 'in:'.implode(',', array_keys(MailboxActionService::ACTIONS))],
            'labelId' => ['required_if:action,label,unlabel', 'nullable', 'integer'],
        ]);
        $label = in_array($data['action'], ['label', 'unlabel'], true)
            ? $account->labels()->where('type', 'user')->whereKey($data['labelId'])->firstOrFail()
            : null;

        return $this->guard('action', $account, fn () => $this->actions->apply($account, $data['threadIds'], $data['action'], $label), ['threads' => count($data['threadIds'])]);
    }

    public function saveDraft(Request $request, EmailAccount $account): JsonResponse
    {
        $payload = $this->payload($request, draft: true);

        return $this->guard('draft', $account, fn () => $this->composer->saveDraft($request->user(), $account, $payload));
    }

    public function openDraft(EmailAccount $account, string $gmailMessage): JsonResponse
    {
        return $this->guard('open_draft', $account, fn () => $this->composer->openDraft($account, $gmailMessage)
            ?? abort(404, 'This draft is no longer in Gmail.'));
    }

    public function discardDraft(EmailAccount $account, string $clientKey): JsonResponse
    {
        return $this->guard('discard_draft', $account, function () use ($account, $clientKey) {
            $this->composer->discardDraft($account, $clientKey);

            return ['status' => 'discarded'];
        });
    }

    public function send(Request $request, EmailAccount $account): JsonResponse
    {
        $payload = $this->payload($request, draft: false);
        $submission = $request->validate(['submissionId' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{16,64}$/']])['submissionId'];

        return $this->guard('send', $account, fn () => $this->composer->send($request->user(), $account, $payload, $submission), [
            'recipients' => count($payload['to']) + count($payload['cc']) + count($payload['bcc']),
            'attachments' => count($payload['attachments']),
        ]);
    }

    public function upload(Request $request): JsonResponse
    {
        $request->validate(['file' => ['required', 'file', 'max:'.intdiv(config('mailbox.outgoing_attachment_max_bytes'), 1024)]], [
            'file.max' => 'This file is larger than Gmail\'s 25 MB attachment limit.',
        ]);
        try {
            return response()->json($this->uploads->store($request->user(), $request->file('file')), 201);
        } catch (InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
    }

    public function deleteUpload(Request $request, string $upload): Response
    {
        $this->uploads->delete($request->user(), $upload);

        return response()->noContent();
    }

    /** Composer fields. Recipient addresses are validated here; the sender is never taken from the request. */
    private function payload(Request $request, bool $draft): array
    {
        $data = $request->validate([
            'clientKey' => [$draft ? 'required' : 'nullable', 'string', 'regex:/^[A-Za-z0-9_-]{8,64}$/'],
            'revision' => [$draft ? 'required' : 'nullable', 'integer', 'min:1'],
            'mode' => ['required', 'in:new,reply,replyAll,forward'],
            'to' => ['present', 'array', 'max:100'],
            'cc' => ['present', 'array', 'max:100'],
            'bcc' => ['present', 'array', 'max:100'],
            'to.*.email' => self::ADDRESS,
            'cc.*.email' => self::ADDRESS,
            'bcc.*.email' => self::ADDRESS,
            '*.*.name' => ['nullable', 'string', 'max:200'],
            'subject' => ['nullable', 'string', 'max:998'],
            'html' => ['nullable', 'string', 'max:2000000'],
            'plainText' => ['boolean'],
            'attachments' => ['present', 'array', 'max:50'],
            'attachments.*' => ['string', 'regex:/^(upload:[0-9a-f-]{36}|att:\d{1,20})$/'],
            'source' => ['nullable', 'string', 'regex:/^\d{1,20}:[A-Za-z0-9_-]{1,128}$/'],
        ], [
            '*.*.email.email' => 'One of the recipient addresses is not valid.',
            '*.*.email.not_regex' => 'One of the recipient addresses is not valid.',
        ]);

        return [
            'clientKey' => $data['clientKey'] ?? null,
            'revision' => (int) ($data['revision'] ?? 0),
            'mode' => $data['mode'],
            'to' => $data['to'],
            'cc' => $data['cc'],
            'bcc' => $data['bcc'],
            'subject' => (string) ($data['subject'] ?? ''),
            'html' => (string) ($data['html'] ?? ''),
            'plainText' => (bool) ($data['plainText'] ?? false),
            'attachments' => array_values(array_unique($data['attachments'])),
            'source' => $data['source'] ?? null,
        ];
    }

    /** Same error mapping as GmailMailboxController: safe messages, one account's failure never affects another. */
    private function guard(string $action, EmailAccount $account, callable $work, array $logContext = []): JsonResponse
    {
        abort_unless($account->status === 'connected' || $account->status === 'error', 409, 'Reconnect this account first.');

        $started = microtime(true);
        try {
            $data = $work();
            $status = ($data['status'] ?? null) === 'uncertain' ? 202 : 200;
        } catch (GoogleAuthException $e) {
            Log::warning('Mailbox change failed', ['account_id' => $account->id, 'action' => $action, 'reason' => $e->reason, 'detail' => $e->detail]);
            $status = match ($e->reason) {
                'upgrade_required' => 403,
                'reauth_required', 'insufficient_scope' => 409,
                'temporary' => 503,
                default => 502,
            };
            $data = ['message' => $e->getMessage(), 'reason' => $e->reason];
        } catch (InvalidArgumentException $e) {
            $status = 422;
            $data = ['message' => $e->getMessage()];
        }

        Log::info('Mailbox change', ['account_id' => $account->id, 'action' => $action, 'status' => $status,
            'ms' => (int) round((microtime(true) - $started) * 1000), ...$logContext,
            ...(is_array($data) && isset($data['succeeded']) ? ['succeeded' => $data['succeeded'], 'failed' => $data['failed']] : []),
            ...(is_array($data) && isset($data['status']) && is_string($data['status']) ? ['result' => $data['status']] : [])]);

        return response()->json($data, $status, ['Cache-Control' => 'private, no-store']);
    }
}
