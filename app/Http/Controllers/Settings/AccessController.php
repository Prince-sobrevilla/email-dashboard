<?php

namespace App\Http\Controllers\Settings;

use App\Http\Controllers\Controller;
use App\Models\Invitation;
use App\Models\User;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Owner-only (route middleware `can:manage-access`). Manages who may use the app; it never exposes
 * anyone's connected accounts or mail.
 */
class AccessController extends Controller
{
    public const EXPIRY_DAYS = [1, 3, 7, 14, 30];

    public function index(Request $request): Response
    {
        return Inertia::render('settings/access', [
            'invitations' => Invitation::query()->usable()->latest()->get()->map(fn (Invitation $i) => [
                'id' => $i->id,
                'email' => $i->email,
                'createdAt' => $i->created_at->toIso8601String(),
                'expiresAt' => $i->expires_at->toIso8601String(),
            ]),
            'users' => User::query()->orderBy('id')->get()->map(fn (User $u) => [
                'id' => $u->id,
                'name' => $u->name,
                'email' => $u->email,
                'role' => $u->role,
                'status' => $u->status,
                'createdAt' => $u->created_at?->toIso8601String(),
                'isSelf' => $u->is($request->user()),
            ]),
            'expiryDays' => self::EXPIRY_DAYS,
            // Shown once, right after creation; only the token's hash is stored.
            'inviteLink' => $request->session()->get('invite_link'),
            'mailConfigured' => ! in_array(config('mail.default'), ['log', 'array'], true),
        ]);
    }

    public function storeInvitation(Request $request): RedirectResponse
    {
        $data = $request->validate([
            'email' => ['required', 'string', 'lowercase', 'email', 'max:255', Rule::unique('users', 'email')],
            'expires_in_days' => ['required', 'integer', Rule::in(self::EXPIRY_DAYS)],
        ], ['email.unique' => 'This person already has an account.']);

        $token = DB::transaction(function () use ($request, $data) {
            // One live invitation per address: a new one replaces any older unused one.
            Invitation::query()->usable()->where('email', $data['email'])->update(['revoked_at' => now()]);

            return Invitation::issue($request->user(), $data['email'], (int) $data['expires_in_days'])[1];
        });

        return to_route('access.index')->with('invite_link', route('register.invitation', $token));
    }

    public function revokeInvitation(Invitation $invitation): RedirectResponse
    {
        if ($invitation->accepted_at !== null) {
            throw ValidationException::withMessages(['invitation' => 'This invitation has already been used.']);
        }

        $invitation->forceFill(['revoked_at' => $invitation->revoked_at ?? now()])->save();

        return to_route('access.index');
    }

    public function updateUser(Request $request, User $user): RedirectResponse
    {
        $data = $request->validate(['status' => ['required', Rule::in([User::STATUS_ACTIVE, User::STATUS_DISABLED])]]);

        if ($user->isOwner()) {
            throw ValidationException::withMessages(['status' => 'The owner account cannot be disabled.']);
        }

        $user->forceFill(['status' => $data['status']])->save();

        return to_route('access.index');
    }
}
