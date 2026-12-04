<?php

namespace Tests\Feature;

use App\Models\Invitation;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

class AccessManagementTest extends TestCase
{
    use RefreshDatabase;

    public function test_owner_creates_an_invitation_and_sees_the_link_once()
    {
        $owner = User::factory()->owner()->create();

        $this->actingAs($owner)->post('/settings/invitations', ['email' => 'friend@example.com', 'expires_in_days' => 7])
            ->assertRedirect('/settings/access');

        $invitation = Invitation::sole();
        $this->assertSame('friend@example.com', $invitation->email);
        $this->assertSame($owner->id, $invitation->created_by);
        $this->assertEqualsWithDelta(now()->addDays(7)->timestamp, $invitation->expires_at->timestamp, 5);

        $link = null;
        $this->get('/settings/access')->assertInertia(function (Assert $page) use (&$link) {
            $page->component('settings/access')->has('invitations', 1)->where('invitations.0.email', 'friend@example.com');
            $link = $page->toArray()['props']['inviteLink'];
        });

        // Only the hash is stored, and the stored hash matches the token in the link.
        $token = basename(parse_url($link, PHP_URL_PATH));
        $this->assertSame(64, strlen($token));
        $this->assertSame(Invitation::hashToken($token), $invitation->token_hash);
        $this->assertDatabaseMissing('invitations', ['token_hash' => $token]);

        // The link is flashed for one page view only.
        $this->get('/settings/access')->assertInertia(fn (Assert $page) => $page->where('inviteLink', null));
    }

    public function test_a_new_invitation_replaces_an_older_unused_one_for_the_same_email()
    {
        $owner = User::factory()->owner()->create();
        [$old] = Invitation::issue($owner, 'friend@example.com', 7);

        $this->actingAs($owner)->post('/settings/invitations', ['email' => 'friend@example.com', 'expires_in_days' => 3]);

        $this->assertNotNull($old->fresh()->revoked_at);
        $this->assertSame(1, Invitation::query()->usable()->count());
    }

    public function test_invitations_are_validated()
    {
        $owner = User::factory()->owner()->create();
        $member = User::factory()->create(['email' => 'taken@example.com']);

        $this->actingAs($owner)->post('/settings/invitations', ['email' => 'not-an-email', 'expires_in_days' => 7])->assertSessionHasErrors('email');
        $this->actingAs($owner)->post('/settings/invitations', ['email' => $member->email, 'expires_in_days' => 7])->assertSessionHasErrors('email');
        $this->actingAs($owner)->post('/settings/invitations', ['email' => 'ok@example.com', 'expires_in_days' => 365])->assertSessionHasErrors('expires_in_days');
        $this->assertSame(0, Invitation::count());
    }

    public function test_members_cannot_manage_access()
    {
        $member = User::factory()->create();
        $invitation = Invitation::factory()->create();

        $this->actingAs($member)->get('/settings/access')->assertForbidden();
        $this->actingAs($member)->post('/settings/invitations', ['email' => 'x@example.com', 'expires_in_days' => 7])->assertForbidden();
        $this->actingAs($member)->delete("/settings/invitations/{$invitation->id}")->assertForbidden();
        $this->actingAs($member)->patch("/settings/users/{$member->id}", ['status' => 'disabled'])->assertForbidden();

        $this->assertSame(1, Invitation::count());
        $this->assertNull($invitation->fresh()->revoked_at);
    }

    public function test_owner_revokes_an_unused_invitation_but_not_a_used_one()
    {
        $owner = User::factory()->owner()->create();
        $pending = Invitation::factory()->create();
        $used = Invitation::factory()->create(['accepted_at' => now()]);

        $this->actingAs($owner)->delete("/settings/invitations/{$pending->id}")->assertRedirect('/settings/access');
        $this->assertNotNull($pending->fresh()->revoked_at);

        $this->actingAs($owner)->delete("/settings/invitations/{$used->id}")->assertSessionHasErrors('invitation');
        $this->assertNull($used->fresh()->revoked_at);
    }

    public function test_pending_list_hides_expired_used_and_revoked_invitations()
    {
        $owner = User::factory()->owner()->create();
        Invitation::factory()->create(['email' => 'pending@example.com']);
        Invitation::factory()->create(['expires_at' => now()->subMinute()]);
        Invitation::factory()->create(['accepted_at' => now()]);
        Invitation::factory()->create(['revoked_at' => now()]);

        $this->actingAs($owner)->get('/settings/access')->assertInertia(fn (Assert $page) => $page
            ->has('invitations', 1)->where('invitations.0.email', 'pending@example.com')
            ->missing('invitations.0.token_hash'));
    }

    public function test_owner_disables_and_re_enables_a_member_but_never_the_owner()
    {
        $owner = User::factory()->owner()->create();
        $member = User::factory()->create();

        $this->actingAs($owner)->patch("/settings/users/{$member->id}", ['status' => 'disabled'])->assertRedirect('/settings/access');
        $this->assertSame('disabled', $member->fresh()->status);

        $this->actingAs($owner)->patch("/settings/users/{$member->id}", ['status' => 'active']);
        $this->assertSame('active', $member->fresh()->status);

        $this->actingAs($owner)->patch("/settings/users/{$owner->id}", ['status' => 'disabled'])->assertSessionHasErrors('status');
        $this->assertSame('active', $owner->fresh()->status);
    }

    public function test_owner_cannot_delete_their_own_account()
    {
        $owner = User::factory()->owner()->create();

        $this->actingAs($owner)->delete('/settings/profile', ['password' => 'password'])->assertSessionHasErrors('password');

        $this->assertNotNull($owner->fresh());
    }
}
