<?php

namespace App\Models;

use App\Services\Google\GoogleOAuthService;
use Database\Factories\EmailAccountFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Support\Str;

/**
 * A mailbox connected by one application user. Credentials live in EmailAccountCredential and are never serialized.
 */
class EmailAccount extends Model
{
    public function mailListCaches(): HasMany
    {
        return $this->hasMany(MailListCache::class);
    }

    /** @use HasFactory<EmailAccountFactory> */
    use HasFactory;

    public const COLORS = ['violet', 'sage', 'clay', 'amber', 'sky', 'teal', 'rose', 'slate'];

    public const ICONS = ['briefcase', 'home', 'grid', 'user', 'heart', 'globe', 'book', 'bag'];

    public const STATUSES = ['connected', 'error', 'reauth_required', 'disconnected'];

    /** Only display metadata is mass assignable; ownership, identity, order and default are set by EmailAccountService. */
    protected $fillable = ['nickname', 'color', 'icon'];

    protected $hidden = ['credential', 'default_user_id'];

    protected function casts(): array
    {
        return [
            'is_default' => 'boolean',
            'position' => 'integer',
            'last_synced_at' => 'datetime',
        ];
    }

    /** The only shape sent to the browser (matches MailAccount in resources/js/types/mail.ts). */
    public function toClient(): array
    {
        return [
            'id' => (string) $this->id,
            'provider' => $this->provider,
            'email' => $this->email,
            'name' => $this->display_name ?? $this->email,
            'nickname' => $this->nickname ?: Str::before($this->email, '@'),
            'color' => $this->color,
            'icon' => $this->icon,
            'avatarUrl' => $this->avatar_url,
            'status' => $this->status,
            'statusMessage' => $this->status_message,
            'unreadCount' => (int) ($this->unread_count ?? 0),
            'lastSyncedAt' => $this->last_synced_at?->toIso8601String(),
            'isDefault' => $this->is_default,
            'signature' => $this->preferences->signature ?? '',
            'notificationsMuted' => (bool) ($this->preferences->settings['notificationsMuted'] ?? false),
            'canModify' => $this->status !== 'disconnected' && $this->canModify(),
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function credential(): HasOne
    {
        return $this->hasOne(EmailAccountCredential::class);
    }

    public function preferences(): HasOne
    {
        return $this->hasOne(EmailAccountPreference::class)->withDefault();
    }

    public function syncState(): HasOne
    {
        return $this->hasOne(EmailSyncState::class)->withDefault();
    }

    public function threads(): HasMany
    {
        return $this->hasMany(EmailThread::class);
    }

    public function messages(): HasMany
    {
        return $this->hasMany(EmailMessage::class);
    }

    public function labels(): HasMany
    {
        return $this->hasMany(EmailLabel::class);
    }

    public function drafts(): HasMany
    {
        return $this->hasMany(EmailDraft::class);
    }

    public function submissions(): HasMany
    {
        return $this->hasMany(EmailSubmission::class);
    }

    /** Gmail access that can change mail, drafts and send (gmail.modify), as Google actually granted it. */
    public function canModify(): bool
    {
        return array_intersect(GoogleOAuthService::MODIFY_SCOPES, (array) ($this->credential?->scopes ?? [])) !== [];
    }
}
