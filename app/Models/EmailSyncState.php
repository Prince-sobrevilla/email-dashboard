<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Illuminate\Database\Eloquent\Casts\Attribute;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Str;

class EmailSyncState extends Model
{
    use BelongsToEmailAccount;

    /** Never the owning account or parent IDs: those are set through relations, never from input. */
    protected $fillable = ['history_id', 'status', 'last_synced_at', 'last_attempted_at', 'retry_count', 'last_error', 'error_reason', 'watch_expires_at'];

    protected $attributes = ['status' => 'idle', 'retry_count' => 0];

    protected function casts(): array
    {
        return ['last_synced_at' => 'datetime', 'last_attempted_at' => 'datetime', 'watch_expires_at' => 'datetime', 'retry_count' => 'integer'];
    }

    /** Error text is stored for the user to read, so strip anything token-shaped and keep it short. */
    protected function lastError(): Attribute
    {
        return Attribute::set(fn (?string $value) => $value === null ? null : Str::limit(
            preg_replace('/\b(ya29\.[\w.-]+|1\/\/[\w.-]+|Bearer\s+\S+|(access|refresh)_token["\'=:\s]+[\w.\/-]+)/i', '[redacted]', $value),
            480,
        ));
    }
}
