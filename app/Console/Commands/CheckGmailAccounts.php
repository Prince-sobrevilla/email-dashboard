<?php

namespace App\Console\Commands;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Services\Mail\EmailProviderInterface;
use Illuminate\Console\Command;

/**
 * Live check for connected accounts: refreshes tokens if needed and calls the Gmail profile endpoint.
 * Prints only account IDs, statuses and whether stored tokens are encrypted; never tokens or mail.
 */
class CheckGmailAccounts extends Command
{
    protected $signature = 'app:check-gmail-accounts {--user= : Only accounts of this app user ID}';

    protected $description = 'Verify that each connected Gmail account can reach its Gmail profile (no message content).';

    public function handle(EmailProviderInterface $provider): int
    {
        $accounts = EmailAccount::query()
            ->when($this->option('user'), fn ($q, $id) => $q->where('user_id', $id))
            ->orderBy('user_id')->orderBy('position')->get();

        $rows = $accounts->map(function (EmailAccount $account) use ($provider) {
            $raw = $account->credential()->toBase()->first(['access_token', 'refresh_token']);
            $encrypted = $raw !== null && self::looksEncrypted($raw->access_token) && self::looksEncrypted($raw->refresh_token);

            try {
                $profile = $provider->profile($account);
                $result = 'OK ('.number_format((int) $profile['messagesTotal']).' messages, not downloaded)';
            } catch (GoogleAuthException $e) {
                $result = 'FAILED: '.$e->reason;
            }

            return [$account->id, $account->user_id, $account->fresh()->status, $encrypted ? 'yes' : 'NO', $result];
        });

        $this->table(['Account', 'User', 'Status', 'Tokens encrypted', 'Gmail profile'], $rows->all());

        return $rows->contains(fn ($r) => ! str_starts_with($r[4], 'OK')) ? self::FAILURE : self::SUCCESS;
    }

    /** Laravel's encrypter output is base64 JSON with iv/value/mac; a raw Google token is not. */
    private static function looksEncrypted(?string $value): bool
    {
        $payload = $value === null ? null : json_decode((string) base64_decode($value, true), true);

        return is_array($payload) && isset($payload['iv'], $payload['value'], $payload['mac']);
    }
}
