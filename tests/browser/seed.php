<?php

// Synthetic browser users only. Run with DB_DATABASE=email_dashboard_testing; never a real mailbox.
use App\Models\EmailAccount;
use App\Models\Invitation;
use App\Models\User;
use App\Models\UserPreference;
use App\Services\Mail\MailboxService;
use Illuminate\Contracts\Console\Kernel;

require __DIR__.'/../../vendor/autoload.php';
$app = require __DIR__.'/../../bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();
$connection = config('database.default');
if (! str_ends_with((string) config("database.connections.{$connection}.database"), '_testing')) {
    fwrite(STDERR, 'Browser fixtures require a *_testing database.'.PHP_EOL);
    exit(1);
}
// The invitation scenario registers this synthetic member on every browser run.
User::where('email', 'invited.person@example.test')->where('role', 'member')->delete();
Invitation::where('email', 'invited.person@example.test')->delete();

foreach (['owner', 'member'] as $role) {
    $user = User::firstOrNew(['email' => "browser.{$role}@example.test"]);
    $user->forceFill(['name' => "Browser {$role}", 'role' => $role, 'status' => 'active', 'email_verified_at' => now(), 'password' => 'Browser-check-2026!'])->save();
    $user->preferences()->updateOrCreate([], ['theme' => 'light', 'timezone' => null,
        'account_rail_collapsed' => false,
        'notifications' => UserPreference::DEFAULTS['notifications'],
        'privacy' => UserPreference::DEFAULTS['privacy'],
        'sync' => UserPreference::DEFAULTS['sync']]);
    if ($role !== 'member') {
        continue;
    }
    $user->emailAccounts()->update(['is_default' => false]); // Repeat fixtures after a settings scenario chose a new default.
    $names = ['Work', 'Personal', 'Studio', 'Side project'];
    $total = max(4, min(100, (int) (getenv('UI_ACCOUNT_COUNT') ?: 4)));
    for ($i = 4; $i < $total; $i++) {
        $names[] = 'Mailbox '.str_pad((string) ($i + 1), 2, '0', STR_PAD_LEFT);
    }
    foreach ($names as $i => $nickname) {
        $account = EmailAccount::firstOrNew(['user_id' => $user->id, 'provider' => 'gmail', 'provider_account_id' => 'browser-'.$i]);
        $account->forceFill(['user_id' => $user->id, 'provider' => 'gmail', 'provider_account_id' => 'browser-'.$i, 'email' => ($i === 1 ? 'alex.personal' : strtolower(str_replace(' ', '.', $nickname))).'@gmail.example', 'nickname' => $nickname, 'position' => $i, 'color' => ['violet', 'sage', 'clay', 'amber'][$i % 4], 'icon' => 'briefcase', 'is_default' => $i === 0, 'status' => $i === 3 ? 'reauth_required' : 'connected'])->save();
        $account->credential()->updateOrCreate([], ['access_token' => 'synthetic-browser-token', 'refresh_token' => 'synthetic-browser-refresh', 'expires_at' => now()->addDay(), 'scopes' => [$i === 1 ? 'https://www.googleapis.com/auth/gmail.modify' : 'https://www.googleapis.com/auth/gmail.readonly'], 'token_type' => 'Bearer']);
        if (getenv('UI_CACHE_FIXTURES') === 'true') {
            $rows = [];
            for ($n = 1; $n <= 50; $n++) {
                $rows[] = ['id' => "{$account->id}:t{$n}", 'accountId' => (string) $account->id,
                    'subject' => "Persisted synthetic inbox {$n}", 'snippet' => 'Synthetic cached preview.',
                    'participants' => 'Synthetic Sender', 'from' => ['name' => 'Synthetic Sender', 'email' => 'sender@example.test'],
                    'lastMessageAt' => now()->subHours($n * 5)->toIso8601String(), 'unread' => true, 'starred' => false,
                    'folders' => ['inbox'], 'category' => 'primary', 'labelIds' => [], 'hasAttachments' => false, 'messages' => []];
            }
            $key = hash('sha256', json_encode(['inbox', 'primary', null, '', true, null, null]));
            $account->mailListCaches()->updateOrCreate(['cache_key' => $key], ['payload' => ['threads' => $rows, 'nextPageToken' => null, 'lastSyncedAt' => now()->toIso8601String()], 'checked_at' => now()]);
            $account->forceFill(['last_synced_at' => now()])->save();
            if (count(app(MailboxService::class)->cached($account, ['folder' => 'inbox', 'category' => 'primary', 'unified' => true])['threads']) !== 50) {
                throw new RuntimeException('Synthetic cached-page fixture failed.');
            }
        }
    }
}
echo "Synthetic browser fixtures ready.\n";
