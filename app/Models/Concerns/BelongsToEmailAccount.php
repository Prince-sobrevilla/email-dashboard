<?php

namespace App\Models\Concerns;

use App\Models\EmailAccount;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Shared by every mailbox record: its owner is always reached through its email account. */
trait BelongsToEmailAccount
{
    public function emailAccount(): BelongsTo
    {
        return $this->belongsTo(EmailAccount::class);
    }

    public function ownerId(): ?int
    {
        return $this->emailAccount?->user_id;
    }
}
