<?php

namespace App\Models;

use App\Models\Concerns\BelongsToEmailAccount;
use Database\Factories\EmailLabelFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class EmailLabel extends Model
{
    /** @use HasFactory<EmailLabelFactory> */
    use BelongsToEmailAccount, HasFactory;

    /** Never the owning account or parent IDs: those are set through relations, never from input. */
    protected $fillable = ['provider_label_id', 'name', 'type', 'color'];
}
