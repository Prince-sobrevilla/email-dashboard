<?php

namespace Database\Factories;

use App\Models\EmailAccount;
use App\Models\EmailDraft;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<EmailDraft> */
class EmailDraftFactory extends Factory
{
    public function definition(): array
    {
        return [
            'email_account_id' => EmailAccount::factory(),
            'recipients' => ['to' => [], 'cc' => [], 'bcc' => []],
            'subject' => fake()->sentence(3),
            'body_html' => '<p>'.fake()->sentence().'</p>',
            'sync_status' => 'local',
        ];
    }
}
