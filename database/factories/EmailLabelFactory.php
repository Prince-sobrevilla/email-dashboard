<?php

namespace Database\Factories;

use App\Models\EmailAccount;
use App\Models\EmailLabel;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<EmailLabel> */
class EmailLabelFactory extends Factory
{
    public function definition(): array
    {
        return [
            'email_account_id' => EmailAccount::factory(),
            'provider_label_id' => 'Label_'.fake()->unique()->numberBetween(1, 999999),
            'name' => fake()->word(),
            'type' => 'user',
        ];
    }
}
