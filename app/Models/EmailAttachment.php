<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Database\Factories\EmailAttachmentFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Attachment metadata only; contents are never stored. */
class EmailAttachment extends Model
{
    /** @use HasFactory<EmailAttachmentFactory> */
    use BelongsToEmailAccount, HasFactory;

    /** Never the owning account or parent IDs: those are set through relations, never from input. */
    protected $fillable = ['provider_attachment_id', 'filename', 'mime_type', 'size'];

    protected function casts(): array
    {
        return ['filename' => 'encrypted', 'size' => 'integer'];
    }

    public function message(): BelongsTo
    {
        return $this->belongsTo(EmailMessage::class, 'email_message_id');
    }
}
