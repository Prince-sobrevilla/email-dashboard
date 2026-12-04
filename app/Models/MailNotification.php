<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Created only by background sync for the account's owner; never from request input (no fillable owner IDs). */
class MailNotification extends Model
{
    protected $fillable = [];

    protected function casts(): array
    {
        return ['silent' => 'boolean', 'read_at' => 'datetime'];
    }

    public function account(): BelongsTo
    {
        return $this->belongsTo(EmailAccount::class, 'email_account_id');
    }

    public function message(): BelongsTo
    {
        return $this->belongsTo(EmailMessage::class, 'email_message_id');
    }

    /** Sender and subject come from the encrypted message cache and are left out when the user hides them. */
    public function toClient(array $prefs): array
    {
        $m = $this->message;

        return [
            'id' => $this->id,
            'accountId' => (string) $this->email_account_id,
            'threadId' => $m?->thread ? "{$this->email_account_id}:{$m->thread->provider_thread_id}" : null,
            'sender' => $prefs['hideSender'] || ! $m ? null : ($m->from_name ?: $m->from_email),
            'subject' => $prefs['hideSubject'] || ! $m ? null : ($m->subject ?: '(no subject)'),
            'silent' => $this->silent,
            'read' => $this->read_at !== null,
            'at' => $this->created_at->toIso8601String(),
        ];
    }
}
