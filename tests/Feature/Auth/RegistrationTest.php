<?php

namespace Tests\Feature\Auth;

use App\Models\Invitation;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

class RegistrationTest extends TestCase
{
    use RefreshDatabase;

    /** @return array{0: Invitation, 1: string} */
    private function invite(string $email = 'new.member@example.com', int $days = 7): array
    {
        return Invitation::issue(User::factory()->owner()->create(), $email, $days);
    }

    private function register(string $token, array $overrides = [])
    {
        return $this->post('/register', array_merge([
            'token' => $token,
            'name' => 'New Member',
            'email' => 'new.member@example.com',
            'password' => 'password',
            'password_confirmation' => 'password',
        ], $overrides));
    }

    public function test_registration_page_without_an_invitation_explains_it_is_invite_only()
    {
        $this->get('/register')->assertOk()->assertInertia(fn (Assert $page) => $page
            ->component('auth/register')->where('invitation', null)->where('invalidToken', false));
    }

    public function test_public_registration_is_rejected_without_an_invitation()
    {
        $this->post('/register', [
            'name' => 'Stranger', 'email' => 'stranger@example.com', 'password' => 'password', 'password_confirmation' => 'password',
        ])->assertSessionHasErrors('token');

        $this->assertGuest();
        $this->assertDatabaseMissing('users', ['email' => 'stranger@example.com']);
    }

    public function test_invalid_token_is_rejected()
    {
        $this->get('/register/'.str_repeat('a', 64))->assertHeader('Referrer-Policy', 'no-referrer')->assertInertia(fn (Assert $page) => $page->where('invitation', null)->where('invalidToken', true));

        $this->invite();
        $this->register(str_repeat('a', 64))->assertSessionHasErrors('token');
        $this->assertGuest();
    }

    public function test_valid_invitation_registers_a_member_and_is_marked_used()
    {
        [$invitation, $token] = $this->invite();

        $this->get('/register/'.$token)->assertInertia(fn (Assert $page) => $page
            ->where('invitation.email', 'new.member@example.com')->where('invalidToken', false));

        $this->register($token)->assertRedirect(route('dashboard', absolute: false));

        $this->assertAuthenticated();
        $user = User::where('email', 'new.member@example.com')->sole();
        $this->assertSame('member', $user->role);
        $this->assertNotNull($invitation->fresh()->accepted_at);
        $this->assertSame($user->id, $invitation->fresh()->accepted_user_id);
    }

    public function test_expired_invitation_is_rejected()
    {
        [, $token] = $this->invite(days: 1);
        $this->travel(2)->days();

        $this->register($token)->assertSessionHasErrors('token');
        $this->assertDatabaseMissing('users', ['email' => 'new.member@example.com']);
    }

    public function test_revoked_invitation_is_rejected()
    {
        [$invitation, $token] = $this->invite();
        $invitation->forceFill(['revoked_at' => now()])->save();

        $this->register($token)->assertSessionHasErrors('token');
        $this->assertDatabaseMissing('users', ['email' => 'new.member@example.com']);
    }

    public function test_invitation_cannot_be_reused()
    {
        [, $token] = $this->invite();
        $this->register($token);
        $this->post('/logout');

        $this->register($token, ['email' => 'new.member@example.com', 'name' => 'Second'])->assertSessionHasErrors('token');
        $this->assertSame(1, User::where('email', 'new.member@example.com')->count());
    }

    public function test_invitation_is_restricted_to_the_invited_email()
    {
        [$invitation, $token] = $this->invite();

        $this->register($token, ['email' => 'someone.else@example.com'])->assertSessionHasErrors('email');

        $this->assertGuest();
        $this->assertDatabaseMissing('users', ['email' => 'someone.else@example.com']);
        $this->assertNull($invitation->fresh()->accepted_at);
    }

    public function test_registration_cannot_choose_its_own_role()
    {
        [, $token] = $this->invite();
        $this->register($token, ['role' => 'owner', 'status' => 'active']);

        $this->assertSame('member', User::where('email', 'new.member@example.com')->value('role'));
    }
}
