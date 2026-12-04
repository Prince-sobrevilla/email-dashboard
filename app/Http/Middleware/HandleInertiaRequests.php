<?php

namespace App\Http\Middleware;

use App\Services\Google\GoogleOAuthService;
use App\Services\Mail\MailboxService;
use Illuminate\Foundation\Inspiring;
use Illuminate\Http\Request;
use Inertia\Middleware;

class HandleInertiaRequests extends Middleware
{
    /**
     * The root template that's loaded on the first page visit.
     *
     * @see https://inertiajs.com/server-side-setup#root-template
     *
     * @var string
     */
    protected $rootView = 'app';

    /**
     * Determines the current asset version.
     *
     * @see https://inertiajs.com/asset-versioning
     */
    public function version(Request $request): ?string
    {
        return parent::version($request);
    }

    /**
     * Define the props that are shared by default.
     *
     * @see https://inertiajs.com/shared-data
     *
     * @return array<string, mixed>
     */
    public function share(Request $request): array
    {
        [$message, $author] = str(Inspiring::quotes()->random())->explode('-');

        return array_merge(parent::share($request), [
            ...parent::share($request),
            'name' => config('app.name'),
            'quote' => ['message' => trim($message), 'author' => trim($author)],
            'auth' => [
                // Explicit fields only: nothing secret can reach the browser by accident.
                'user' => $request->user()?->only(['id', 'name', 'email', 'role', 'email_verified_at', 'created_at', 'updated_at']),
            ],
            'mailbox' => fn () => $request->user() ? [
                'demo' => (bool) config('app.demo_mode'),
                // Only whether Google is set up; client ID and secret never reach the browser.
                'googleConfigured' => GoogleOAuthService::isConfigured(),
                // Server-level background sync switch (EMAIL_BACKGROUND_SYNC_ENABLED).
                'backgroundSync' => (bool) config('mailbox.background_sync'),
                // Result of the last Gmail connection attempt (user-safe message, no tokens or codes).
                'connection' => $request->session()->get('oauth'),
                'cached' => app(MailboxService::class)->bootstrap($request->user()),
                // Unread = Gmail's own inbox counter as last read (MailboxService::labels), never a count of cached rows.
                'accounts' => MailboxService::withCachedUnread($request->user()->emailAccounts()->with(['preferences', 'credential:id,email_account_id,scopes'])->get())
                    ->map->toClient()
                    ->all(),
            ] : null,
            'preferences' => fn () => $request->user()?->preferences->toClient(),
        ]);
    }
}
