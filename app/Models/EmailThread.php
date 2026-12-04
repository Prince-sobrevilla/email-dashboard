<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Database\Factories\EmailThreadFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class EmailThread extends Model
{
    /** @use HasFactory<EmailThreadFactory> */
    use BelongsToEmailAccount, HasFactory;

    /** Never the owning account or parent IDs: those are set through relations, never from input. */
    protected $fillable = ['provider_thread_id', 'subject', 'last_message_at', 'message_count'];

    protected function casts(): array
    {
        return ['subject' => 'encrypted', 'last_message_at' => 'datetime', 'message_count' => 'integer'];
    }

    public function messages(): HasMany
    {
        return $this->hasMany(EmailMessage::class)->orderBy('received_at');
    }
}
