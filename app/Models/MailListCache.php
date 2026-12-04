<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Illuminate\Database\Eloquent\Model;

class MailListCache extends Model
{
    protected $table = 'mail_list_cache';

    use BelongsToEmailAccount;

    protected $fillable = ['cache_key', 'payload', 'checked_at'];

    protected $hidden = ['payload'];

    protected function casts(): array
    {
        return ['payload' => 'encrypted:array', 'checked_at' => 'datetime'];
    }
}
