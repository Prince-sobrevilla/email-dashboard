<?php

namespace Database\Factories;

use App\Models\EmailAccount;
use App\Models\EmailThread;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<EmailThread> */
class EmailThreadFactory extends Factory
{
    public function definition(): array
    {
        return [
            'email_account_id' => EmailAccount::factory(),
            'provider_thread_id' => fake()->unique()->regexify('[0-9a-f]{16}'),
            'subject' => fake()->sentence(4),
            'last_message_at' => now(),
            'message_count' => 1,
        ];
    }
}
