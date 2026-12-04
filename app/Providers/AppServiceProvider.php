<?php

namespace App\Providers;

use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailDraft;
use App\Models\EmailLabel;
use App\Models\EmailMessage;
use App\Models\EmailSyncState;
use App\Models\EmailThread;
use App\Models\MailListCache;
use App\Models\User;
use App\Policies\MailboxPolicy;
use App\Services\Mail\EmailProviderInterface;
use App\Services\Mail\GmailProvider;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;
use Illuminate\Validation\Rules\Password;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        $this->app->bind(EmailProviderInterface::class, GmailProvider::class);
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        Password::defaults(fn () => $this->app->isProduction() ? Password::min(12) : Password::min(8));

        Gate::define('manage-access', fn (User $user) => $user->isOwner() && $user->isActive());

        foreach ([EmailAccount::class, EmailThread::class, EmailMessage::class, EmailLabel::class, EmailDraft::class, EmailAttachment::class, EmailSyncState::class] as $model) {
            Gate::policy($model, MailboxPolicy::class);
        }
        Gate::policy(MailListCache::class, MailboxPolicy::class);

        // Mailbox route parameters resolve only through the signed-in user's own accounts, so another
        // user's ID is a 404 (not a 403 that would confirm it exists). Policies re-check on top.
        $scoped = [
            'account' => 'emailAccounts',
            'thread' => 'emailThreads',
            'message' => 'emailMessages',
            'label' => 'emailLabels',
            'draft' => 'emailDrafts',
            'attachment' => 'emailAttachments',
        ];
        foreach ($scoped as $parameter => $relation) {
            Route::bind($parameter, function (string $id) use ($relation) {
                $user = request()->user() ?? abort(404);
                abort_unless(ctype_digit($id), 404);

                return $user->{$relation}()->whereKey($id)->firstOrFail();
            });
        }
    }
}
