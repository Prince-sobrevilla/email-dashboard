<?php

namespace App\Models;

use Database\Factories\InvitationFactory;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Single-use, expiring invitation for one email address. Only the SHA-256 of the token is stored;
 * the token itself (256 random bits) is shown to the owner once. SHA-256 without salt is enough for
 * a token this random, and it allows an indexed lookup.
 */
class Invitation extends Model
{
    /** @use HasFactory<InvitationFactory> */
    use HasFactory;

    protected $fillable = ['email', 'expires_at'];

    protected $hidden = ['token_hash'];

    protected function casts(): array
    {
        return ['expires_at' => 'datetime', 'accepted_at' => 'datetime', 'revoked_at' => 'datetime'];
    }

    /** @return array{0: self, 1: string} the invitation and its plain token */
    public static function issue(User $owner, string $email, int $days): array
    {
        $token = bin2hex(random_bytes(32));
        $invitation = new self(['email' => mb_strtolower(trim($email)), 'expires_at' => now()->addDays($days)]);
        $invitation->token_hash = self::hashToken($token);
        $invitation->created_by = $owner->id;
        $invitation->save();

        return [$invitation, $token];
    }

    public static function hashToken(string $token): string
    {
        return hash('sha256', $token);
    }

    public static function findUsable(string $token): ?self
    {
        return self::query()->usable()->where('token_hash', self::hashToken($token))->first();
    }

    public function scopeUsable(Builder $query): void
    {
        $query->whereNull('accepted_at')->whereNull('revoked_at')->where('expires_at', '>', now());
    }

    public function isUsable(): bool
    {
        return $this->accepted_at === null && $this->revoked_at === null && $this->expires_at->isFuture();
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }
}
