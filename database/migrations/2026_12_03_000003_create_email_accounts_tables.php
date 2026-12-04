<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('email_accounts', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('provider', 32);
            // Stable provider identity (Google "sub"), unique per application user, never assumed global.
            $table->string('provider_account_id', 191);
            $table->string('email');
            $table->string('display_name')->nullable();
            $table->string('avatar_url', 2048)->nullable();
            $table->string('nickname', 60)->nullable();
            $table->string('color', 16)->default('violet');
            $table->string('icon', 16)->default('briefcase');
            $table->unsignedInteger('position')->default(0);
            $table->boolean('is_default')->default(false);
            // NULL unless is_default, so the unique index below allows exactly one default account per user.
            $table->unsignedBigInteger('default_user_id')->nullable()->virtualAs('case when is_default = 1 then user_id end');
            $table->string('status', 24)->default('connected');
            $table->string('status_message')->nullable();
            $table->timestamp('last_synced_at')->nullable();
            $table->timestamps();

            $table->unique(['user_id', 'provider', 'provider_account_id']);
            $table->unique('default_user_id');
            $table->index(['user_id', 'position']);
        });

        // Kept apart from account metadata so normal account queries never load secrets.
        Schema::create('email_account_credentials', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->unique()->constrained()->cascadeOnDelete();
            $table->text('access_token');               // encrypted (APP_KEY)
            $table->text('refresh_token')->nullable();  // encrypted (APP_KEY)
            $table->timestamp('expires_at')->nullable();
            $table->text('scopes')->nullable();         // JSON list of granted scopes
            $table->string('token_type', 32)->nullable();
            $table->timestamps();
        });

        Schema::create('email_account_preferences', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->unique()->constrained()->cascadeOnDelete();
            $table->text('signature')->nullable();
            $table->json('settings')->nullable();
            $table->timestamps();
        });

        Schema::create('email_sync_states', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->unique()->constrained()->cascadeOnDelete();
            $table->string('history_id', 64)->nullable();
            $table->string('status', 24)->default('idle');
            $table->timestamp('last_synced_at')->nullable();
            $table->timestamp('last_attempted_at')->nullable();
            $table->unsignedSmallInteger('retry_count')->default(0);
            $table->string('last_error', 500)->nullable(); // sanitized: no tokens, no message content
            $table->timestamps();
        });

        Schema::create('user_preferences', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->unique()->constrained()->cascadeOnDelete();
            $table->string('theme', 8)->default('system');
            $table->string('timezone', 64)->nullable();
            $table->json('notifications')->nullable();
            $table->json('privacy')->nullable();
            $table->json('sync')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('user_preferences');
        Schema::dropIfExists('email_sync_states');
        Schema::dropIfExists('email_account_preferences');
        Schema::dropIfExists('email_account_credentials');
        Schema::dropIfExists('email_accounts');
    }
};
