<?php

namespace App\Models;

// use Illuminate\Contracts\Auth\MustVerifyEmail;
use Database\Factories\UserFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasManyThrough;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;

class User extends Authenticatable
{
    /** @use HasFactory<UserFactory> */
    use HasFactory, Notifiable;

    public const ROLE_OWNER = 'owner';

    public const ROLE_MEMBER = 'member';

    public const STATUS_ACTIVE = 'active';

    public const STATUS_DISABLED = 'disabled';

    /**
     * The attributes that are mass assignable. Role and status are never mass assignable.
     *
     * @var list<string>
     */
    protected $fillable = [
        'name',
        'email',
        'password',
    ];

    /**
     * The attributes that should be hidden for serialization.
     *
     * @var list<string>
     */
    protected $hidden = [
        'password',
        'remember_token',
    ];

    /**
     * Get the attributes that should be cast.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'email_verified_at' => 'datetime',
            'password' => 'hashed',
        ];
    }

    public function isOwner(): bool
    {
        return $this->role === self::ROLE_OWNER;
    }

    public function isActive(): bool
    {
        return $this->status === self::STATUS_ACTIVE;
    }

    public function emailAccounts(): HasMany
    {
        return $this->hasMany(EmailAccount::class)->orderBy('position')->orderBy('id');
    }

    public function preferences(): HasOne
    {
        return $this->hasOne(UserPreference::class)->withDefault();
    }

    // Mailbox records reachable only through accounts this user owns. Use these, never Model::find(), for request input.
    public function emailThreads(): HasManyThrough
    {
        return $this->hasManyThrough(EmailThread::class, EmailAccount::class);
    }

    public function emailMessages(): HasManyThrough
    {
        return $this->hasManyThrough(EmailMessage::class, EmailAccount::class);
    }

    public function emailLabels(): HasManyThrough
    {
        return $this->hasManyThrough(EmailLabel::class, EmailAccount::class);
    }

    public function emailDrafts(): HasManyThrough
    {
        return $this->hasManyThrough(EmailDraft::class, EmailAccount::class);
    }

    public function emailAttachments(): HasManyThrough
    {
        return $this->hasManyThrough(EmailAttachment::class, EmailAccount::class);
    }

    public function emailSyncStates(): HasManyThrough
    {
        return $this->hasManyThrough(EmailSyncState::class, EmailAccount::class);
    }

    public function mailListCaches(): HasManyThrough
    {
        return $this->hasManyThrough(MailListCache::class, EmailAccount::class);
    }
}
