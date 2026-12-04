<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class CreateOwnerCommandTest extends TestCase
{
    use RefreshDatabase;

    public function test_it_creates_the_owner_with_a_hashed_prompted_password()
    {
        $this->artisan('app:create-owner', ['--name' => 'Ada Owner', '--email' => 'Ada@Example.com'])
            ->expectsQuestion('Password', 'a-long-secret')
            ->expectsQuestion('Repeat the password', 'a-long-secret')
            ->assertSuccessful();

        $owner = User::where('email', 'ada@example.com')->sole();
        $this->assertTrue($owner->isOwner());
        $this->assertNotSame('a-long-secret', $owner->password);
        $this->assertTrue(Hash::check('a-long-secret', $owner->password));
    }

    public function test_it_refuses_mismatched_or_short_passwords()
    {
        $this->artisan('app:create-owner', ['--name' => 'Ada', '--email' => 'ada@example.com'])
            ->expectsQuestion('Password', 'a-long-secret')
            ->expectsQuestion('Repeat the password', 'different-secret')
            ->assertFailed();

        $this->artisan('app:create-owner', ['--name' => 'Ada', '--email' => 'ada@example.com'])
            ->expectsQuestion('Password', 'short')
            ->expectsQuestion('Repeat the password', 'short')
            ->assertFailed();

        $this->assertSame(0, User::count());
    }

    public function test_there_is_only_one_owner()
    {
        User::factory()->owner()->create();

        $this->artisan('app:create-owner', ['--name' => 'Second', '--email' => 'second@example.com'])->assertFailed();

        $this->assertSame(1, User::where('role', 'owner')->count());
    }

    public function test_it_can_promote_an_existing_user_without_changing_the_password()
    {
        $user = User::factory()->create(['email' => 'existing@example.com']);
        $hash = $user->password;

        $this->artisan('app:create-owner', ['--email' => 'existing@example.com'])
            ->expectsConfirmation('existing@example.com already has an account. Make it the owner? Its password stays the same.', 'yes')
            ->assertSuccessful();

        $this->assertTrue($user->fresh()->isOwner());
        $this->assertSame($hash, $user->fresh()->password);
    }
}
