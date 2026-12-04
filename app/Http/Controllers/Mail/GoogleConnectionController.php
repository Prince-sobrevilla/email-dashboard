<?php

namespace App\Http\Controllers\Mail;

use App\Exceptions\GoogleAuthException;
use App\Http\Controllers\Controller;
use App\Models\EmailAccount;
use App\Services\EmailAccountService;
use App\Services\Google\GoogleOAuthService;
use App\Services\Mail\GmailProvider;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Inertia\Inertia;
use Symfony\Component\HttpFoundation\Response;

/**
 * Connects Gmail accounts to the signed-in app user through Google OAuth. Google never signs anyone
 * in to this app. The callback always returns to the dashboard (no caller-supplied redirect), and the
 * owning user and account come only from the server-side attempt, never from the request.
 */
class GoogleConnectionController extends Controller
{
    public function __construct(
        private GoogleOAuthService $oauth,
        private GmailProvider $gmail,
        private EmailAccountService $accounts,
    ) {}

    public function connect(Request $request): Response
    {
        return $this->start($request, null);
    }

    public function reconnect(Request $request, EmailAccount $account): Response
    {
        return $this->start($request, $account);
    }

    /** Asks Google for gmail.modify on an existing account; nothing changes here until Google answers. */
    public function upgrade(Request $request, EmailAccount $account): Response
    {
        return $this->start($request, $account, true);
    }

    public function callback(Request $request): RedirectResponse
    {
        try {
            $grant = $this->oauth->handleCallback($request->user(), $request->query());

            // Proves the token reaches this exact Gmail mailbox (no message content is read).
            $profile = $this->gmail->profileWithToken($grant['tokens']['access_token']);
            if (! GmailProvider::sameMailbox($profile['email'], $grant['identity']['email'])) {
                throw new GoogleAuthException('identity_invalid', detail: 'gmail profile address differs from id_token email');
            }

            [$account, $outcome] = $this->accounts->connectGoogle(
                $request->user(), $grant['identity'], $grant['tokens'], $grant['attempt']['account_id'],
            );
        } catch (GoogleAuthException $e) {
            // Reason codes only: no tokens, codes, secrets or addresses (see GoogleAuthException::$detail).
            Log::warning('Gmail connection failed', ['user_id' => $request->user()->id, 'reason' => $e->reason, 'detail' => $e->detail]);

            return to_route('dashboard')->with('oauth', ['status' => 'error', 'reason' => $e->reason, 'message' => $e->getMessage()]);
        }

        if ($grant['attempt']['upgrade']) {
            // What Google granted decides the result, not the fact that the consent screen returned.
            return to_route('dashboard')->with('oauth', $account->canModify()
                ? ['status' => 'upgraded', 'accountId' => (string) $account->id, 'message' => "{$account->email} can now read, send and organize mail."]
                : ['status' => 'error', 'reason' => 'upgrade_declined', 'accountId' => (string) $account->id, 'message' => "Google did not grant the permission to send and organize mail. {$account->email} stays read-only and keeps working."]);
        }

        $message = match ($outcome) {
            'connected' => "{$account->email} is connected. Mailbox not synchronized yet.",
            'reconnected' => "{$account->email} is reconnected.",
            default => "{$account->email} was already connected. Its Google authorization was renewed.",
        };

        return to_route('dashboard')->with('oauth', ['status' => $outcome, 'accountId' => (string) $account->id, 'message' => $message]);
    }

    public function disconnect(EmailAccount $account): RedirectResponse
    {
        $this->accounts->disconnect($account);

        return back();
    }

    public function destroy(EmailAccount $account): RedirectResponse
    {
        $this->accounts->remove($account);

        return back();
    }

    private function start(Request $request, ?EmailAccount $account, bool $upgrade = false): Response
    {
        try {
            $url = $this->oauth->authorizationUrl($request->user(), $account, $upgrade);
        } catch (GoogleAuthException $e) {
            return back()->with('oauth', ['status' => 'error', 'reason' => $e->reason, 'message' => $e->getMessage()]);
        }

        // Inertia::location makes the browser leave the SPA for Google's own page.
        return Inertia::location($url);
    }
}
