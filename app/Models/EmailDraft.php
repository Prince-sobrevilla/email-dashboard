<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use App\Services\Mail\MailHtmlSanitizer;
use Database\Factories\EmailDraftFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class EmailDraft extends Model
{
    /** @use HasFactory<EmailDraftFactory> */
    use BelongsToEmailAccount, HasFactory;

    /** The account is fixed at creation; requests may change only the content. */
    protected $fillable = ['recipients', 'subject', 'body_html'];

    /** Drafts may later quote received mail, so stored HTML is always sanitized (KNOWN_ISSUES 18, resolved). */
    protected static function booted(): void
    {
        static::saving(function (EmailDraft $draft) {
            if ($draft->isDirty('body_html')) {
                $draft->body_html = app(MailHtmlSanitizer::class)->draft($draft->body_html);
            }
        });
    }

    protected function casts(): array
    {
        return ['recipients' => 'array', 'body_html' => 'encrypted'];
    }
}
