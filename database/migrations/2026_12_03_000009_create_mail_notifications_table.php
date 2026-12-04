<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 08: new-mail notifications. Additive only. A row points at the cached message (content stays encrypted
 * there, never copied); the hashed Gmail message ID makes a notification unique per account, so a restart,
 * reconnect or repeated history page can never notify twice.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('mail_notifications', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->foreignId('email_account_id')->constrained()->cascadeOnDelete();
            $table->foreignId('email_message_id')->nullable()->constrained()->nullOnDelete();
            $table->char('message_key', 64); // sha256 of the Gmail message ID
            $table->boolean('silent')->default(false); // arrived during quiet hours: listed, never alerted
            $table->timestamp('read_at')->nullable();
            $table->timestamps();
            $table->unique(['email_account_id', 'message_key']);
            $table->index(['user_id', 'id']);
        });

        Schema::table('email_sync_states', function (Blueprint $table) {
            $table->string('error_reason', 32)->nullable()->after('last_error'); // rate_limited | temporary | ...
        });
    }

    public function down(): void
    {
        Schema::table('email_sync_states', fn (Blueprint $table) => $table->dropColumn('error_reason'));
        Schema::dropIfExists('mail_notifications');
    }
};
