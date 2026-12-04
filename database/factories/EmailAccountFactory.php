<?php

namespace Database\Factories;

use App\Models\EmailAccount;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * Synthetic accounts for tests only (`.example` addresses). Never seeded into a real database.
 *
 * @extends Factory<EmailAccount>
 */
class EmailAccountFactory extends Factory
{
    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'provider' => 'gmail',
            'provider_account_id' => (string) fake()->unique()->numberBetween(100000000, 999999999),
            'email' => fake()->unique()->userName().'@gmail.example',
            'display_name' => fake()->name(),
            'nickname' => fake()->randomElement(['Work', 'Personal', 'Studio', 'Side project']),
            'color' => 'violet',
            'icon' => 'briefcase',
            'position' => 0,
            'is_default' => false,
            'status' => 'connected',
        ];
    }
}
