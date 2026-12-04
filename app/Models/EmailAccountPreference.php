<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Illuminate\Database\Eloquent\Model;

class EmailAccountPreference extends Model
{
    use BelongsToEmailAccount;

    protected $fillable = ['signature', 'settings'];

    protected function casts(): array
    {
        return ['settings' => 'array'];
    }
}
