<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Models\Invitation;
use App\Models\User;
use Illuminate\Auth\Events\Registered;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rules;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Invitation-only registration. There is no public sign-up: every account needs an unused, unexpired,
 * unrevoked invitation for that exact email address. New users are always members.
 */
class RegisteredUserController extends Controller
{
    public function create(?string $token = null): Response
    {
        $invitation = $token !== null ? Invitation::findUsable($token) : null;

        return Inertia::render('auth/register', [
            'invitation' => $invitation ? ['email' => $invitation->email, 'token' => $token] : null,
            'invalidToken' => $token !== null && $invitation === null,
        ]);
    }

    /**
     * @throws ValidationException
     */
    public function store(Request $request): RedirectResponse
    {
        $request->validate([
            'token' => ['required', 'string', 'size:64'],
            'name' => ['required', 'string', 'max:255'],
            'email' => ['required', 'string', 'lowercase', 'email', 'max:255'],
            'password' => ['required', 'confirmed', Rules\Password::defaults()],
        ]);

        $user = DB::transaction(function () use ($request) {
            $invitation = Invitation::query()
                ->where('token_hash', Invitation::hashToken($request->string('token')))
                ->lockForUpdate()
                ->first();

            if (! $invitation?->isUsable()) {
                throw ValidationException::withMessages(['token' => 'This invitation is invalid, expired or already used. Ask the owner for a new link.']);
            }
            if (! hash_equals($invitation->email, $request->string('email')->lower()->value())) {
                throw ValidationException::withMessages(['email' => 'Use the email address this invitation was sent to.']);
            }
            if (User::query()->where('email', $invitation->email)->exists()) {
                throw ValidationException::withMessages(['email' => 'An account with this email already exists. Sign in instead.']);
            }

            $user = new User(['name' => $request->string('name'), 'email' => $invitation->email, 'password' => $request->string('password')]);
            try {
                $user->forceFill(['role' => User::ROLE_MEMBER, 'status' => User::STATUS_ACTIVE])->save();
            } catch (UniqueConstraintViolationException) {
                // Two invitations for one address accepted at the same moment: answer like the check above.
                throw ValidationException::withMessages(['email' => 'An account with this email already exists. Sign in instead.']);
            }
            $invitation->forceFill(['accepted_at' => now(), 'accepted_user_id' => $user->id])->save();

            return $user;
        });

        event(new Registered($user));

        Auth::login($user);
        $request->session()->regenerate();

        return to_route('dashboard');
    }
}
