<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Database\Factories\EmailMessageFactory;
use DomainException;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;

class EmailMessage extends Model
{
    /** @use HasFactory<EmailMessageFactory> */
    use BelongsToEmailAccount, HasFactory;

    /** Never the owning account or parent IDs: those are set through relations, never from input. */
    protected $fillable = ['provider_message_id', 'from_name', 'from_email', 'recipients', 'subject', 'snippet', 'body_text', 'body_html', 'body_cached_at', 'received_at', 'is_read', 'is_starred', 'has_attachments'];

    /** Cached bodies are private mail content: never part of a default serialization. */
    protected $hidden = ['body_text', 'body_html'];

    /** Every content field is encrypted at rest (D-036); Gmail search, not SQL, finds messages. */
    protected function casts(): array
    {
        return [
            'from_name' => 'encrypted',
            'from_email' => 'encrypted',
            'recipients' => 'encrypted:array',
            'subject' => 'encrypted',
            'snippet' => 'encrypted',
            'body_text' => 'encrypted',
            'body_html' => 'encrypted',
            'body_cached_at' => 'datetime',
            'received_at' => 'datetime',
            'is_read' => 'boolean',
            'is_starred' => 'boolean',
            'has_attachments' => 'boolean',
        ];
    }

    public function thread(): BelongsTo
    {
        return $this->belongsTo(EmailThread::class, 'email_thread_id');
    }

    public function labels(): BelongsToMany
    {
        return $this->belongsToMany(EmailLabel::class, 'email_message_labels')->withPivot('email_account_id');
    }

    public function attachments(): HasMany
    {
        return $this->hasMany(EmailAttachment::class);
    }

    /** Labels belong to one account; the composite foreign key rejects a mismatch too, this gives a clear error first. */
    public function attachLabel(EmailLabel $label): void
    {
        if ((int) $label->email_account_id !== (int) $this->email_account_id) {
            throw new DomainException('A label can only be applied to messages of its own account.');
        }

        $this->labels()->syncWithoutDetaching([$label->id => ['email_account_id' => $this->email_account_id]]);
    }
}
