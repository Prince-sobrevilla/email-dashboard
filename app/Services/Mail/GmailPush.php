<?php

namespace App\Services\Mail;

use App\Jobs\SyncMailbox;
use App\Models\EmailAccount;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use Throwable;

/**
 * Gmail push (docs/CONFIGURATION.md, Gmail push). Gmail publishes "this mailbox changed" (address and history ID only, never mail)
 * to a Pub/Sub topic; this pulls those notices and queues the normal background sync for the matching accounts at
 * once. The sync itself, its cursor, backoff and notifications are unchanged. Scheduled sync remains the fallback.
 */
class GmailPush
{
    private const PUBSUB = 'https://pubsub.googleapis.com/v1/';

    private const SCOPE = 'https://www.googleapis.com/auth/pubsub';

    /** Renew a watch this long before Gmail lets it expire (Gmail allows 7 days). */
    private const RENEW_BEFORE_SECONDS = 86400;

    /** Service-account access token: kept in this process's memory only, never stored. */
    private ?array $token = null;

    /** Controlled test: register and sync this one account only (app:gmail-push --account). */
    public ?int $only = null;

    public function __construct(private GmailProvider $gmail, private BackgroundSync $sync) {}

    /** On only with background sync on and a complete, well-formed configuration. */
    public static function enabled(): bool
    {
        $c = config('mailbox.push');

        return BackgroundSync::available()
            && preg_match('#^projects/[a-z][a-z0-9-]{4,29}/topics/[A-Za-z][\w.~+%-]{2,254}$#', (string) ($c['topic'] ?? ''))
            && preg_match('#^projects/[a-z][a-z0-9-]{4,29}/subscriptions/[A-Za-z][\w.~+%-]{2,254}$#', (string) ($c['subscription'] ?? ''))
            && is_file((string) ($c['credentials'] ?? ''));
    }

    /** Registers (or renews) the watch of every account that syncs in the background. Returns how many were renewed. */
    public function renewWatches(): int
    {
        if (! self::enabled()) {
            return 0;
        }
        $renewed = 0;
        foreach ($this->sync->eligible(EmailAccount::query()->when($this->only, fn ($q) => $q->whereKey($this->only))) as $account) {
            $state = $account->syncState;
            if ($state->watch_expires_at?->gt(now()->addSeconds(self::RENEW_BEFORE_SECONDS))) {
                continue;
            }
            try {
                $expires = $this->gmail->watch($account, config('mailbox.push.topic'));
                $state->forceFill(['email_account_id' => $account->id, 'watch_expires_at' => $expires])->save();
                $renewed++;
            } catch (Throwable $e) {
                // Scheduled sync still covers this account; the next run tries again. No address or token is logged.
                Log::warning('mailbox.push_watch_failed', ['account' => $account->id, 'error' => class_basename($e)]);
            }
        }

        return $renewed;
    }

    /**
     * One pull: waits briefly for notices, queues a sync for every account they name, then acknowledges them.
     * Returns the number of notices received.
     */
    public function pullOnce(): int
    {
        $subscription = config('mailbox.push.subscription');
        $response = Http::withToken($this->accessToken())->timeout(90)->acceptJson()
            ->post(self::PUBSUB.$subscription.':pull', ['maxMessages' => 100]);
        if (! $response->successful()) {
            if ($response->status() === 401) {
                $this->token = null;
            }
            throw new RuntimeException('Pub/Sub pull failed with HTTP '.$response->status());
        }
        $received = (array) $response->json('receivedMessages', []);
        if ($received === []) {
            return 0;
        }

        $addresses = [];
        foreach ($received as $item) {
            $notice = json_decode((string) base64_decode((string) ($item['message']['data'] ?? ''), true), true);
            $address = is_array($notice) ? strtolower(trim((string) ($notice['emailAddress'] ?? ''))) : '';
            if ($address !== '' && filter_var($address, FILTER_VALIDATE_EMAIL)) {
                $addresses[$address] = true;
            }
        }
        $this->queueSyncs(array_keys($addresses));

        // Acknowledged after queuing: a crash in between redelivers the notice, and a duplicate sync is harmless.
        $ackIds = array_values(array_filter(array_map(fn ($i) => $i['ackId'] ?? null, $received), 'is_string'));
        if ($ackIds !== []) {
            Http::withToken($this->accessToken())->timeout(30)->acceptJson()
                ->post(self::PUBSUB.$subscription.':acknowledge', ['ackIds' => $ackIds])->throw();
        }

        return count($received);
    }

    /** Every account with one of these addresses, for every user who connected it, if it syncs in the background. */
    public function queueSyncs(array $addresses): int
    {
        if ($addresses === [] || ! BackgroundSync::available()) {
            return 0;
        }
        $accounts = $this->sync->eligible(EmailAccount::query()->whereIn('email_accounts.email', $addresses)->when($this->only, fn ($q) => $q->whereKey($this->only)))
            // A failing account keeps its backoff: a burst of mail must not hammer Gmail while it is refusing us.
            ->filter(fn (EmailAccount $a) => ! in_array($a->syncState?->status, ['error', 'rate_limited'], true) || $this->sync->isDue($a));
        // Own queue, worked first (--queue=push,default): a change Gmail just announced never waits behind scheduled checks.
        $accounts->each(fn (EmailAccount $a) => SyncMailbox::dispatch($a->id)->onQueue('push'));

        return $accounts->count();
    }

    /** OAuth service-account flow (RFC 7523): a signed JWT exchanged for a one-hour Pub/Sub token. */
    private function accessToken(): string
    {
        if ($this->token && $this->token['expires'] > time() + 60) {
            return $this->token['value'];
        }
        $key = json_decode((string) file_get_contents(config('mailbox.push.credentials')), true);
        if (! is_array($key) || ($key['type'] ?? '') !== 'service_account' || empty($key['client_email']) || empty($key['private_key'])) {
            throw new RuntimeException('GMAIL_PUSH_CREDENTIALS is not a Google service-account key file.');
        }
        $tokenUri = $key['token_uri'] ?? 'https://oauth2.googleapis.com/token';
        $now = time();
        $b64 = fn (string $s) => rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
        $unsigned = $b64(json_encode(['alg' => 'RS256', 'typ' => 'JWT'])).'.'.$b64(json_encode([
            'iss' => $key['client_email'], 'scope' => self::SCOPE, 'aud' => $tokenUri, 'iat' => $now, 'exp' => $now + 3600,
        ]));
        if (! openssl_sign($unsigned, $signature, $key['private_key'], OPENSSL_ALGO_SHA256)) {
            throw new RuntimeException('The service-account key could not sign a token.');
        }
        $response = Http::asForm()->timeout(30)->post($tokenUri, [
            'grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            'assertion' => $unsigned.'.'.$b64($signature),
        ]);
        if (! $response->successful() || ! is_string($response->json('access_token'))) {
            throw new RuntimeException('Google refused the service-account key (HTTP '.$response->status().').');
        }
        $this->token = ['value' => $response->json('access_token'), 'expires' => $now + (int) $response->json('expires_in', 3600)];

        return $this->token['value'];
    }
}
