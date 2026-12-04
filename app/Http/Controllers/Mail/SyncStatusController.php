<?php

namespace App\Http\Controllers\Mail;

use App\Http\Controllers\Controller;
use App\Models\EmailAccount;
use App\Models\MailNotification;
use App\Models\UserPreference;
use App\Services\Mail\BackgroundSync;
use App\Services\Mail\MailboxService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The browser's lightweight poll (docs/BACKGROUND_SYNC.md): database and cache reads only, never a Gmail call, so
 * any number of open tabs costs no Gmail quota. Everything is the signed-in user's own: no IDs come from the request
 * except a notification watermark, which only filters the user's own rows.
 */
class SyncStatusController extends Controller
{
    public function __construct(private BackgroundSync $sync) {}

    public function status(Request $request): JsonResponse
    {
        $data = $request->validate(['after' => ['nullable', 'integer', 'min:0']]);
        $user = $request->user();
        $prefs = $user->preferences->toClient();
        $accounts = $user->emailAccounts()->with(['syncState', 'user.preferences', 'preferences'])->orderBy('position')->orderBy('id')->get();
        MailboxService::withCachedUnread($accounts);

        $rows = $accounts->map(fn (EmailAccount $a) => [
            'id' => (string) $a->id,
            'health' => $this->sync->health($a),
            'lastSyncedAt' => $a->syncState->last_synced_at?->toIso8601String(),
            'error' => in_array($this->sync->health($a), ['rate_limited', 'temporary_error'], true) ? $a->syncState->last_error : null,
            'unread' => $a->unread_count,
            'muted' => (bool) ($a->preferences->settings['notificationsMuted'] ?? false),
            // Changes whenever this account's cursor moves; the cursor itself is not sent.
            'version' => substr(hash('sha256', $a->id.'|'.$a->syncState->history_id), 0, 12),
        ]);

        $query = MailNotification::where('user_id', $user->id);
        $new = (clone $query)->where('id', '>', $data['after'] ?? 0)->with('message.thread')->orderByDesc('id')->limit(20)->get();

        return response()->json([
            'sync' => $prefs['sync'],
            'available' => BackgroundSync::available(),
            'accounts' => $rows->values(),
            'notifications' => $new->map(fn ($n) => $n->toClient($prefs['notifications']))->values(),
            'unseen' => (clone $query)->whereNull('read_at')->count(),
            'latestId' => (int) ((clone $query)->max('id') ?? 0),
            'quiet' => UserPreference::inQuietHours($prefs),
        ])->header('Cache-Control', 'no-store');
    }

    /** Recent notifications for the in-app list. */
    public function index(Request $request): JsonResponse
    {
        $prefs = $request->user()->preferences->toClient();
        $items = MailNotification::where('user_id', $request->user()->id)->with('message.thread')->orderByDesc('id')->limit(50)->get();

        return response()->json(['notifications' => $items->map(fn ($n) => $n->toClient($prefs['notifications']))->values()]);
    }

    public function markRead(Request $request): JsonResponse
    {
        $data = $request->validate(['ids' => ['sometimes', 'array', 'max:100'], 'ids.*' => ['integer']]);
        $query = MailNotification::where('user_id', $request->user()->id)->whereNull('read_at');
        if (isset($data['ids'])) {
            $query->whereIn('id', $data['ids']);
        }

        return response()->json(['updated' => $query->update(['read_at' => now()])]);
    }

    /** Sync Now (and Retry failed accounts): queued, so it runs even if this tab closes. */
    public function syncNow(Request $request): JsonResponse
    {
        $data = $request->validate(['failed' => ['sometimes', 'boolean']]);
        if (! BackgroundSync::available()) {
            return response()->json(['message' => 'Background sync is switched off on this server. Nothing was queued.', 'reason' => 'sync_disabled', 'queued' => 0], 409);
        }

        return response()->json(['queued' => $this->sync->dispatchFor($request->user(), (bool) ($data['failed'] ?? false))]);
    }
}
