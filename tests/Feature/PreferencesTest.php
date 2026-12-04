<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

class PreferencesTest extends TestCase
{
    use RefreshDatabase;

    private array $changes = [
        'accountRailCollapsed' => false,
        'theme' => 'dark',
        'timezone' => 'Asia/Manila',
        'notifications' => [
            'newMail' => false, 'onlyPrimary' => false, 'sound' => true, 'desktop' => true, 'hideSender' => true, 'hideSubject' => false,
            'quietHours' => true, 'quietStart' => '21:30', 'quietEnd' => '06:00',
        ],
        'privacy' => ['blockRemoteImages' => false, 'loadAccountAvatars' => false],
        'sync' => ['enabled' => false, 'seconds' => 300],
    ];

    public function test_new_users_get_safe_defaults()
    {
        $this->actingAs(User::factory()->create())->get('/settings/mail')->assertInertia(fn (Assert $page) => $page
            ->where('preferences.theme', 'system')
            ->where('preferences.accountRailCollapsed', false)
            ->where('preferences.privacy.blockRemoteImages', true)
            ->where('preferences.sync', ['enabled' => true, 'seconds' => 60])
            ->where('preferences.notifications.desktop', false));
    }

    public function test_preferences_survive_reload_and_a_new_login()
    {
        $user = User::factory()->create();
        $this->actingAs($user)->patch('/settings/preferences', $this->changes)->assertSessionHasNoErrors();

        $this->get('/settings/mail')->assertInertia(fn (Assert $page) => $page->where('preferences', $this->changes));

        $this->post('/logout');
        $this->post('/login', ['email' => $user->email, 'password' => 'password']);
        $this->get('/dashboard')->assertInertia(fn (Assert $page) => $page->where('preferences', $this->changes));
    }

    public function test_account_rail_preference_is_validated_scoped_and_persists_across_login(): void
    {
        $user = User::factory()->create();
        $other = User::factory()->create();
        $this->actingAs($user)->patchJson('/settings/preferences', ['accountRailCollapsed' => true, 'user_id' => $other->id])->assertOk()->assertJson(['saved' => true]);
        $this->patch('/settings/preferences', ['privacy' => ['loadAccountAvatars' => false]])->assertSessionHasNoErrors();
        $this->get('/dashboard')->assertInertia(fn (Assert $page) => $page->where('preferences.accountRailCollapsed', true));
        $this->assertFalse($other->fresh()->preferences->toClient()['accountRailCollapsed']);
        $this->post('/logout');
        $this->post('/login', ['email' => $user->email, 'password' => 'password']);
        $this->get('/dashboard')->assertInertia(fn (Assert $page) => $page->where('preferences.accountRailCollapsed', true));
        $this->patch('/settings/preferences', ['accountRailCollapsed' => 'invalid'])->assertSessionHasErrors('accountRailCollapsed');
        $this->patch('/settings/preferences', ['accountRailCollapsed' => false])->assertSessionHasNoErrors();
        $this->assertFalse($user->fresh()->preferences->toClient()['accountRailCollapsed']);
        $this->assertFalse(config('mailbox.background_sync'));
    }

    public function test_partial_updates_keep_other_preferences()
    {
        $user = User::factory()->create();
        $this->actingAs($user)->patch('/settings/preferences', $this->changes);
        $this->actingAs($user)->patch('/settings/preferences', ['theme' => 'light']);

        $this->get('/settings/mail')->assertInertia(fn (Assert $page) => $page
            ->where('preferences.theme', 'light')->where('preferences.timezone', 'Asia/Manila'));
    }

    public function test_avatar_privacy_is_saved_without_resetting_remote_image_privacy(): void
    {
        $user = User::factory()->create();
        $this->actingAs($user)->patch('/settings/preferences', ['privacy' => ['blockRemoteImages' => false]])->assertSessionHasNoErrors();
        $this->patch('/settings/preferences', ['privacy' => ['loadAccountAvatars' => false]])->assertSessionHasNoErrors();
        $this->get('/settings/mail')->assertInertia(fn (Assert $page) => $page
            ->where('preferences.privacy', ['blockRemoteImages' => false, 'loadAccountAvatars' => false]));
        $this->patch('/settings/preferences', ['privacy' => ['loadAccountAvatars' => 'invalid']])->assertSessionHasErrors('privacy.loadAccountAvatars');
    }

    public function test_sending_one_key_of_a_group_keeps_its_siblings()
    {
        $user = User::factory()->create();
        $this->actingAs($user)->patch('/settings/preferences', $this->changes);
        $this->actingAs($user)->patch('/settings/preferences', ['notifications' => ['sound' => false]]);

        $this->get('/settings/mail')->assertInertia(fn (Assert $page) => $page
            ->where('preferences.notifications', ['sound' => false] + $this->changes['notifications']));
    }

    public function test_invalid_preferences_are_rejected()
    {
        $user = User::factory()->create();
        $this->actingAs($user);

        $this->patch('/settings/preferences', ['theme' => 'neon'])->assertSessionHasErrors('theme');
        $this->patch('/settings/preferences', ['timezone' => 'Mars/Olympus'])->assertSessionHasErrors('timezone');
        $this->patch('/settings/preferences', ['sync' => ['seconds' => 1]])->assertSessionHasErrors('sync.seconds');
        $this->patch('/settings/preferences', ['notifications' => ['quietStart' => '25:00']])->assertSessionHasErrors('notifications.quietStart');
        $this->patch('/settings/preferences', ['notifications' => ['newMail' => true, 'evil' => true]])->assertSessionHasErrors('notifications');
        $this->assertDatabaseCount('user_preferences', 0);
    }

    public function test_a_user_cannot_change_someone_elses_preferences()
    {
        $victim = User::factory()->create();
        $attacker = User::factory()->create();

        $this->actingAs($attacker)->patch('/settings/preferences', ['theme' => 'dark', 'user_id' => $victim->id]);

        $this->assertSame('system', $victim->fresh()->preferences->toClient()['theme']);
        $this->assertSame('dark', $attacker->fresh()->preferences->theme);
        $this->assertDatabaseMissing('user_preferences', ['user_id' => $victim->id]);
    }
}
