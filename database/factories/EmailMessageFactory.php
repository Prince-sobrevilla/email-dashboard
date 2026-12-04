<?php

namespace Database\Factories;

use App\Models\EmailAccount;
use App\Models\EmailMessage;
use App\Models\EmailThread;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<EmailMessage> */
class EmailMessageFactory extends Factory
{
    public function definition(): array
    {
        return [
            'email_account_id' => EmailAccount::factory(),
            // The thread is created in the message's own account.
            'email_thread_id' => fn (array $a) => EmailThread::factory()->create(['email_account_id' => $a['email_account_id']])->id,
            'provider_message_id' => fake()->unique()->regexify('[0-9a-f]{16}'),
            'from_name' => fake()->name(),
            'from_email' => fake()->userName().'@sender.example',
            'recipients' => ['to' => [['name' => '', 'email' => 'me@gmail.example']], 'cc' => [], 'bcc' => []],
            'subject' => fake()->sentence(4),
            'snippet' => fake()->sentence(),
            'received_at' => now(),
            'is_read' => false,
            'is_starred' => false,
            'has_attachments' => false,
        ];
    }
}
