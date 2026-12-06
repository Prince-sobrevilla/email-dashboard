<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// Local Gmail cache retention (docs/EMAIL_SYNC.md). Only this app's copies are removed.
Schedule::command('app:prune-mail-cache')->daily();

// Background sync (Phase 08, docs/BACKGROUND_SYNC.md): only queues jobs; a queue worker runs them.
Schedule::command('app:sync-mailboxes')->everyFifteenSeconds()->withoutOverlapping(2);

// Gmail push (docs/CONFIGURATION.md, Gmail push): Gmail drops a watch after 7 days; renew a day early. Does nothing when push is off.
Schedule::command('app:gmail-watch')->hourly()->withoutOverlapping();
