<?php

namespace App\Http\Controllers\Mail;

use App\Exceptions\GoogleAuthException;
use App\Http\Controllers\Controller;
use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Services\Mail\GmailProvider;
use App\Services\Mail\MailboxService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\HeaderUtils;
use Symfony\Component\HttpFoundation\Response;

/**
 * Read-only Gmail mailbox endpoints (JSON). {account} and {attachment} are bound through the signed-in user's
 * own accounts (AppServiceProvider), so another user's IDs are a 404. Responses carry message content only for
 * the conversation explicitly opened; logs carry timings and counts only, never content.
 */
class GmailMailboxController extends Controller
{
    /** Types a browser may show inline; everything else is a download. SVG is excluded (it can carry script). */
    private const INLINE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

    public function __construct(private MailboxService $mailbox) {}

    public function labels(Request $request, EmailAccount $account): JsonResponse
    {
        return $this->guard('labels', $account, fn () => $this->mailbox->labels($account, $request->boolean('fresh'), $request->boolean('unified')));
    }

    public function index(Request $request, EmailAccount $account): JsonResponse
    {
        $view = $request->validate([
            'folder' => ['nullable', 'in:'.implode(',', array_keys(MailboxService::FOLDERS))],
            'category' => ['nullable', 'in:'.implode(',', array_keys(MailboxService::CATEGORIES))],
            'label' => ['nullable', 'integer'],
            'q' => ['nullable', 'string', 'max:1000'],
            'pageToken' => ['nullable', 'string', 'max:512', 'regex:/^[A-Za-z0-9_-]+$/'],
            'unified' => ['sometimes', 'boolean'],
            'before' => ['nullable', 'integer', 'min:1', 'max:9999999999'],
            'cached' => ['sometimes', 'boolean'],
        ]);

        if ($request->boolean('cached')) {
            return response()->json($this->mailbox->cached($account, $view), 200, ['Cache-Control' => 'private, no-store']);
        }

        return $this->guard('list', $account, fn () => $this->mailbox->list($account, $view, $view['pageToken'] ?? null, $request->boolean('fresh')));
    }

    public function thread(Request $request, EmailAccount $account, string $gmailThread): JsonResponse
    {
        $images = $request->has('images') ? $request->boolean('images') : ! ($request->user()->preferences->privacy['blockRemoteImages'] ?? true);

        return $this->guard('thread', $account, fn () => $this->mailbox->thread($account, $gmailThread, $images)
            ?? abort(404, 'This conversation is no longer in Gmail.'));
    }

    public function attachment(Request $request, EmailAccount $account, EmailAttachment $attachment): Response
    {
        abort_unless((int) $attachment->email_account_id === (int) $account->id, 404);

        $file = null;
        $response = $this->guard('attachment', $account, function () use ($account, $attachment, &$file) {
            $file = $this->mailbox->attachment($account, $attachment);

            return [];
        });
        if ($response->status() !== 200) {
            return $response;
        }
        abort_if($file === null, 410, 'This attachment is no longer available. Open the message again and retry.');

        $inline = $request->boolean('inline') && in_array($file['mimeType'], self::INLINE_TYPES, true);
        $type = $inline ? $file['mimeType'] : 'application/octet-stream';
        $name = $file['filename'] !== '' ? $file['filename'] : 'attachment';
        $fallback = preg_replace('/[^A-Za-z0-9._-]+/', '_', $name) ?: 'attachment';

        return response($file['bytes'], 200, [
            'Content-Type' => $type,
            'Content-Length' => (string) strlen($file['bytes']),
            'Content-Disposition' => HeaderUtils::makeDisposition($inline ? 'inline' : 'attachment', $name, $fallback),
            'X-Content-Type-Options' => 'nosniff',
            'Content-Security-Policy' => "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
            'Cache-Control' => 'private, no-store',
            'Referrer-Policy' => 'no-referrer',
        ]);
    }

    /** Maps provider failures to safe JSON and records timing; one account's failure never affects another. */
    private function guard(string $action, EmailAccount $account, callable $work): JsonResponse
    {
        abort_if($account->status === 'disconnected', 409, 'This account is disconnected.');

        GmailProvider::$requests = 0;
        $started = microtime(true);
        try {
            $data = $work();
            $status = 200;
        } catch (GoogleAuthException $e) {
            Log::warning('Mailbox request failed', ['account_id' => $account->id, 'action' => $action, 'reason' => $e->reason, 'detail' => $e->detail]);
            $status = match ($e->reason) {
                'reauth_required', 'insufficient_scope' => 409,
                'temporary' => 503,
                default => 502,
            };
            $data = ['message' => $e->getMessage(), 'reason' => $e->reason];
        } catch (InvalidArgumentException) {
            $status = 404;
            $data = ['message' => 'Not found.'];
        }

        $ms = (int) round((microtime(true) - $started) * 1000);
        if (config('mailbox.perf_log')) {
            Log::info('Mailbox request', ['account_id' => $account->id, 'action' => $action, 'status' => $status, 'ms' => $ms, 'gmail_requests' => GmailProvider::$requests, ...(is_array($data) && isset($data['stats']) ? $data['stats'] : [])]);
        }

        return response()->json($data, $status, [
            'Server-Timing' => "app;dur={$ms}",
            'X-Gmail-Requests' => (string) GmailProvider::$requests,
            'Cache-Control' => 'private, no-store',
        ]);
    }
}
