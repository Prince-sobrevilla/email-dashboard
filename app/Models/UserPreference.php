<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** Application-level preferences: theme, timezone, notifications (Phase 08), privacy and background sync (Phase 08). */
class UserPreference extends Model
{
    public const THEMES = ['light', 'dark', 'system'];

    /** Background sync intervals in seconds (docs/BACKGROUND_SYNC.md). */
    public const SYNC_SECONDS = [30, 60, 120, 300, 900];

    public const DEFAULTS = [
        'theme' => 'system',
        'timezone' => null,
        'notifications' => [
            'newMail' => true, 'onlyPrimary' => true, 'sound' => false, 'desktop' => false,
            'hideSender' => false, 'hideSubject' => false,
            'quietHours' => false, 'quietStart' => '22:00', 'quietEnd' => '07:00',
        ],
        'privacy' => ['blockRemoteImages' => true, 'loadAccountAvatars' => true],
        'sync' => ['enabled' => true, 'seconds' => 60],
    ];

    protected $fillable = ['theme', 'timezone', 'notifications', 'privacy', 'sync', 'account_rail_collapsed'];

    protected function casts(): array
    {
        return ['notifications' => 'array', 'privacy' => 'array', 'sync' => 'array', 'account_rail_collapsed' => 'boolean'];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /** Stored values over defaults (unknown or retired keys, such as the pre-Phase 08 sync.interval, are dropped). */
    public function toClient(): array
    {
        return self::resolve($this);
    }

    public static function resolve(?self $p): array
    {
        $group = fn (string $g) => array_merge(self::DEFAULTS[$g], array_intersect_key($p?->{$g} ?? [], self::DEFAULTS[$g]));

        return [
            'accountRailCollapsed' => $p?->account_rail_collapsed ?? false,
            'theme' => $p?->theme ?? self::DEFAULTS['theme'],
            'timezone' => $p?->timezone,
            'notifications' => $group('notifications'),
            'privacy' => $group('privacy'),
            'sync' => $group('sync'),
        ];
    }

    /** Quiet hours in the user's timezone; a window may cross midnight (22:00-07:00). */
    public static function inQuietHours(array $prefs, ?\DateTimeInterface $at = null): bool
    {
        $n = $prefs['notifications'];
        if (! $n['quietHours'] || $n['quietStart'] === $n['quietEnd']) {
            return false;
        }
        $now = now($prefs['timezone'] ?: config('app.timezone'));
        if ($at) {
            $now = $now->setTimestamp($at->getTimestamp());
        }
        $t = $now->format('H:i');

        return $n['quietStart'] < $n['quietEnd'] ? $t >= $n['quietStart'] && $t < $n['quietEnd'] : $t >= $n['quietStart'] || $t < $n['quietEnd'];
    }
}
