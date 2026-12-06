<?php

namespace App\Console\Commands;

use App\Services\Mail\GmailPush;
use Illuminate\Console\Command;

/** Scheduled hourly: renews Gmail push registrations a day before they expire (docs/CONFIGURATION.md, Gmail push). */
class RenewGmailWatches extends Command
{
    protected $signature = 'app:gmail-watch';

    protected $description = 'Renew Gmail push registrations that expire within a day (changes no mail)';

    public function handle(GmailPush $push): int
    {
        if (! GmailPush::enabled()) {
            $this->line('Gmail push is off. Nothing to renew.');

            return self::SUCCESS;
        }
        $this->line('Renewed '.$push->renewWatches().' watch(es).');

        return self::SUCCESS;
    }
}
