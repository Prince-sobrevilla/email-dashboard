<?php

namespace App\Policies;

use App\Models\EmailAccount;
use App\Models\User;
use Illuminate\Database\Eloquent\Model;

/**
 * One rule for every mailbox record: only the application user who owns the email account may see or
 * change it. Roles do not matter here: the owner role grants no access to members' mail.
 */
class MailboxPolicy
{
    public function view(User $user, Model $record): bool
    {
        return $this->owns($user, $record);
    }

    public function update(User $user, Model $record): bool
    {
        return $this->owns($user, $record);
    }

    public function delete(User $user, Model $record): bool
    {
        return $this->owns($user, $record);
    }

    private function owns(User $user, Model $record): bool
    {
        $ownerId = $record instanceof EmailAccount ? $record->user_id : $record->ownerId();

        return $user->isActive() && $ownerId !== null && (int) $ownerId === (int) $user->id;
    }
}
