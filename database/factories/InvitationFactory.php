<?php

namespace Database\Factories;

use App\Models\Invitation;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * Tests that need the plain token should use Invitation::issue() instead.
 *
 * @extends Factory<Invitation>
 */
class InvitationFactory extends Factory
{
    public function definition(): array
    {
        return [
            'email' => fake()->unique()->safeEmail(),
            'token_hash' => Invitation::hashToken(bin2hex(random_bytes(32))),
            'created_by' => User::factory()->owner(),
            'expires_at' => now()->addDays(7),
        ];
    }
}
