<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Illuminate\Database\Eloquent\Model;

/** One send attempt, keyed by the composer's submission ID (duplicate-send guard). Holds no message content. */
class EmailSubmission extends Model
{
    use BelongsToEmailAccount;

    protected $guarded = ['id'];
}
