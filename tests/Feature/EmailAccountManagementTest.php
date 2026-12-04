<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

class EmailAccountManagementTest extends TestCase
{
    use RefreshDatabase;

    private function accounts(User $user, int $n): array
    {
        return collect(range(0, $n - 1))->map(fn ($i) => EmailAccount::factory()->for($user)->create([
            'position' => $i, 'nickname' => "Account {$i}", 'is_default' => $i === 0,
        ]))->all();
    }

    public function test_a_user_can_have_many_accounts_with_no_fixed_limit()
    {
        $user = User::factory()->create();
        $this->accounts($user, 60);

        $this->actingAs($user)->get('/dashboard')->assertInertia(fn (Assert $page) => $page
            ->has('mailbox.accounts', 60)
            ->where('mailbox.accounts.0.nickname', 'Account 0')
            ->where('mailbox.accounts.59.nickname', 'Account 59'));
    }

    public function test_the_same_provider_account_cannot_be_connected_twice_by_one_user()
    {
        $user = User::factory()->create();
        EmailAccount::factory()->for($user)->create(['provider_account_id' => '1234']);

        $this->expectException(QueryException::class);
        EmailAccount::factory()->for($user)->create(['provider_account_id' => '1234']);
    }

    public function test_provider_ids_are_scoped_per_user_not_global()
    {
        EmailAccount::factory()->create(['provider_account_id' => '1234']);
        EmailAccount::factory()->create(['provider_account_id' => '1234']);

        $this->assertSame(2, EmailAccount::where('provider_account_id', '1234')->count());
    }

    public function test_nickname_color_icon_and_signature_update_and_persist()
    {
        $user = User::factory()->create();
        [$account] = $this->accounts($user, 1);

        $this->actingAs($user)->patch("/email-accounts/{$account->id}", [
            'nickname' => 'Clients', 'color' => 'teal', 'icon' => 'globe', 'signature' => 'Thanks, Alex',
        ])->assertSessionHasNoErrors();

        $this->actingAs($user)->get('/settings/accounts')->assertInertia(fn (Assert $page) => $page
            ->where('mailbox.accounts.0.nickname', 'Clients')
            ->where('mailbox.accounts.0.color', 'teal')
            ->where('mailbox.accounts.0.icon', 'globe')
            ->where('mailbox.accounts.0.signature', 'Thanks, Alex'));
    }

    public function test_account_updates_are_validated()
    {
        $user = User::factory()->create();
        [$account] = $this->accounts($user, 1);

        $this->actingAs($user)->patch("/email-accounts/{$account->id}", ['nickname' => ''])->assertSessionHasErrors('nickname');
        $this->actingAs($user)->patch("/email-accounts/{$account->id}", ['color' => 'neon'])->assertSessionHasErrors('color');
        $this->actingAs($user)->patch("/email-accounts/{$account->id}", ['icon' => 'skull'])->assertSessionHasErrors('icon');
        // Identity and ownership are not editable through this endpoint.
        $this->actingAs($user)->patch("/email-accounts/{$account->id}", ['email' => 'x@evil.example', 'user_id' => 999, 'status' => 'connected']);

        $fresh = $account->fresh();
        $this->assertSame('Account 0', $fresh->nickname);
        $this->assertSame($account->email, $fresh->email);
        $this->assertSame($user->id, $fresh->user_id);
    }

    public function test_reordering_persists()
    {
        $user = User::factory()->create();
        [$a, $b, $c] = $this->accounts($user, 3);

        $this->actingAs($user)->put('/email-accounts/order', ['ids' => [$c->id, $a->id, $b->id]])->assertSessionHasNoErrors();

        $this->assertSame([$c->id, $a->id, $b->id], $user->emailAccounts()->pluck('id')->all());
    }

    public function test_reordering_rejects_missing_duplicate_or_foreign_ids()
    {
        $user = User::factory()->create();
        [$a, $b] = $this->accounts($user, 2);
        $foreign = EmailAccount::factory()->create();

        foreach ([[$a->id], [$a->id, $a->id], [$a->id, $b->id, $foreign->id], [$a->id, $foreign->id]] as $ids) {
            $this->actingAs($user)->put('/email-accounts/order', ['ids' => $ids])->assertSessionHasErrors('ids');
        }

        $this->assertSame([$a->id, $b->id], $user->emailAccounts()->pluck('id')->all());
        $this->assertSame(0, $foreign->fresh()->position);
    }

    public function test_exactly_one_default_account_per_user()
    {
        $user = User::factory()->create();
        [$a, $b] = $this->accounts($user, 2);
        $other = EmailAccount::factory()->create(['is_default' => true]);

        $this->actingAs($user)->post("/email-accounts/{$b->id}/default")->assertSessionHasNoErrors();

        $this->assertFalse($a->fresh()->is_default);
        $this->assertTrue($b->fresh()->is_default);
        $this->assertSame(1, $user->emailAccounts()->where('is_default', true)->count());
        $this->assertTrue($other->fresh()->is_default, 'Another user\'s default is untouched.');
    }

    public function test_the_database_rejects_a_second_default()
    {
        $user = User::factory()->create();
        $this->accounts($user, 1);

        $this->expectException(QueryException::class);
        EmailAccount::factory()->for($user)->create(['is_default' => true]);
    }

    public function test_an_account_that_needs_reconnecting_cannot_become_default()
    {
        $user = User::factory()->create();
        [$a, $b] = $this->accounts($user, 2);
        $b->forceFill(['status' => 'reauth_required'])->save();

        $this->actingAs($user)->post("/email-accounts/{$b->id}/default")->assertSessionHasErrors('account');

        $this->assertTrue($a->fresh()->is_default);
    }

    public function test_account_metadata_persists_across_sessions()
    {
        $user = User::factory()->create();
        [$a, $b] = $this->accounts($user, 2);

        $this->actingAs($user)->patch("/email-accounts/{$b->id}", ['nickname' => 'Renamed']);
        $this->actingAs($user)->put('/email-accounts/order', ['ids' => [$b->id, $a->id]]);
        $this->post('/logout');
        $this->assertGuest();

        $this->post('/login', ['email' => $user->email, 'password' => 'password']);
        $this->get('/dashboard')->assertInertia(fn (Assert $page) => $page
            ->where('mailbox.accounts.0.id', (string) $b->id)
            ->where('mailbox.accounts.0.nickname', 'Renamed'));
    }

    public function test_demo_mode_is_off_unless_explicitly_enabled()
    {
        $user = User::factory()->create();
        $this->actingAs($user)->get('/dashboard')->assertInertia(fn (Assert $page) => $page
            ->where('mailbox.demo', false)->has('mailbox.accounts', 0));

        config(['app.demo_mode' => true]);
        $this->actingAs($user)->get('/dashboard')->assertInertia(fn (Assert $page) => $page->where('mailbox.demo', true));
    }
}
