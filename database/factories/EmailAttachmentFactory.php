<?php

namespace Database\Factories;

use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailMessage;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<EmailAttachment> */
class EmailAttachmentFactory extends Factory
{
    public function definition(): array
    {
        return [
            'email_account_id' => EmailAccount::factory(),
            'email_message_id' => fn (array $a) => EmailMessage::factory()->create(['email_account_id' => $a['email_account_id']])->id,
            'provider_attachment_id' => fake()->regexify('[A-Za-z0-9_-]{40}'),
            'filename' => fake()->word().'.pdf',
            'mime_type' => 'application/pdf',
            'size' => 2400000,
        ];
    }
}
