<?php

namespace App\Http\Controllers\Settings;

use App\Http\Controllers\Controller;
use App\Models\UserPreference;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/** Always the signed-in user's own preferences: there is no user ID in the request to tamper with. */
class PreferencesController extends Controller
{
    public function update(Request $request): RedirectResponse|JsonResponse
    {
        $data = $request->validate([
            'accountRailCollapsed' => ['sometimes', 'required', 'boolean'],
            'theme' => ['sometimes', 'required', Rule::in(UserPreference::THEMES)],
            'timezone' => ['sometimes', 'nullable', 'timezone:all'],
            'notifications' => ['sometimes', 'required', 'array:newMail,onlyPrimary,sound,desktop,hideSender,hideSubject,quietHours,quietStart,quietEnd'],
            'notifications.newMail' => ['boolean'],
            'notifications.onlyPrimary' => ['boolean'],
            'notifications.sound' => ['boolean'],
            'notifications.desktop' => ['boolean'],
            'notifications.hideSender' => ['boolean'],
            'notifications.hideSubject' => ['boolean'],
            'notifications.quietHours' => ['boolean'],
            'notifications.quietStart' => ['date_format:H:i'],
            'notifications.quietEnd' => ['date_format:H:i'],
            'privacy' => ['sometimes', 'required', 'array:blockRemoteImages,loadAccountAvatars'],
            'privacy.*' => ['boolean'],
            'sync' => ['sometimes', 'required', 'array:enabled,seconds'],
            'sync.enabled' => ['boolean'],
            'sync.seconds' => ['integer', Rule::in(UserPreference::SYNC_SECONDS)],
        ]);

        if (array_key_exists('accountRailCollapsed', $data)) {
            $data['account_rail_collapsed'] = filter_var($data['accountRailCollapsed'], FILTER_VALIDATE_BOOLEAN);
            unset($data['accountRailCollapsed']);
        }

        // Booleans arrive as true/false or "1"/"0"; store real booleans.
        foreach (['notifications', 'privacy', 'sync'] as $group) {
            foreach ($data[$group] ?? [] as $key => $value) {
                $data[$group][$key] = match (true) {
                    $key === 'seconds' => (int) $value,
                    in_array($key, ['quietStart', 'quietEnd'], true) => $value,
                    default => filter_var($value, FILTER_VALIDATE_BOOLEAN),
                };
            }
        }

        // Merge groups over what is stored, so sending one key never resets its siblings.
        $current = $request->user()->preferences()->first();
        foreach (['notifications', 'privacy', 'sync'] as $group) {
            if (isset($data[$group])) {
                $data[$group] = array_merge($current?->{$group} ?? [], $data[$group]);
            }
        }

        $request->user()->preferences()->updateOrCreate([], $data);

        if ($request->expectsJson()) {
            return response()->json(['saved' => true]);
        }

        return back();
    }
}
