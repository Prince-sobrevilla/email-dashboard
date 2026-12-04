<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rules\Password;

/**
 * Creates the single application owner. The password is always typed at a hidden prompt, never passed
 * as an option (which would land in shell history), and no credentials exist in code.
 */
class CreateOwner extends Command
{
    protected $signature = 'app:create-owner {--name= : Display name} {--email= : Sign-in email address}';

    protected $description = 'Create the application owner (or promote an existing user to owner)';

    public function handle(): int
    {
        if (User::query()->where('role', User::ROLE_OWNER)->exists()) {
            $this->error('An owner already exists. There is one owner per installation.');

            return self::FAILURE;
        }

        $email = mb_strtolower(trim((string) ($this->option('email') ?: $this->ask('Owner email address'))));
        if (Validator::make(['email' => $email], ['email' => ['required', 'email', 'max:255']])->fails()) {
            $this->error('Enter a valid email address.');

            return self::FAILURE;
        }

        if ($existing = User::query()->where('email', $email)->first()) {
            if (! $this->confirm("{$email} already has an account. Make it the owner? Its password stays the same.")) {
                return self::FAILURE;
            }
            $existing->forceFill(['role' => User::ROLE_OWNER, 'status' => User::STATUS_ACTIVE])->save();
            $this->info("{$email} is now the owner.");

            return self::SUCCESS;
        }

        $name = trim((string) ($this->option('name') ?: $this->ask('Owner name')));
        $password = (string) $this->secret('Password');
        $confirmation = (string) $this->secret('Repeat the password');

        $validator = Validator::make(
            ['name' => $name, 'password' => $password, 'password_confirmation' => $confirmation],
            ['name' => ['required', 'string', 'max:255'], 'password' => ['required', 'confirmed', Password::defaults()]],
        );
        if ($validator->fails()) {
            foreach ($validator->errors()->all() as $message) {
                $this->error($message);
            }

            return self::FAILURE;
        }

        $user = new User(['name' => $name, 'email' => $email, 'password' => $password]);
        $user->forceFill(['role' => User::ROLE_OWNER, 'status' => User::STATUS_ACTIVE, 'email_verified_at' => now()])->save();

        $this->info("Owner {$email} created. Sign in at ".url('/login').'.');

        return self::SUCCESS;
    }
}
