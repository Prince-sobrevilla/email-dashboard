<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * OAuth tokens for one email account, encrypted at rest with APP_KEY (Laravel `encrypted` cast).
 * Never serialized, never passed to Inertia or JSON responses, never logged.
 */
class EmailAccountCredential extends Model
{
    protected $fillable = ['access_token', 'refresh_token', 'expires_at', 'scopes', 'token_type'];

    protected $hidden = ['access_token', 'refresh_token'];

    protected function casts(): array
    {
        return [
            'access_token' => 'encrypted',
            'refresh_token' => 'encrypted',
            'expires_at' => 'datetime',
            'scopes' => 'array',
        ];
    }

    public function emailAccount(): BelongsTo
    {
        return $this->belongsTo(EmailAccount::class);
    }
}
