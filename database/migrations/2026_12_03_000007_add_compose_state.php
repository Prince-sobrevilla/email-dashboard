<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 06 (additive). Drafts live in Gmail; the local row only maps the composer's key to the Gmail draft and
 * orders autosaves (revision). Submissions record each send attempt by a client-generated ID so a repeated
 * click, retry or second tab can never send the same message twice. Neither table holds message content.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('email_drafts', function (Blueprint $table) {
            $table->string('client_key', 64)->nullable()->after('provider_draft_id');
            $table->unsignedInteger('revision')->default(0)->after('client_key');
            $table->string('provider_thread_id', 191)->nullable()->after('revision');
            // Reply threading headers of the message being answered (RFC 5322 IDs, not content).
            $table->text('in_reply_to')->nullable()->after('provider_thread_id');
            $table->text('reference_ids')->nullable()->after('in_reply_to');
            $table->unique(['email_account_id', 'client_key']);
        });

        Schema::create('email_submissions', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->constrained()->cascadeOnDelete();
            $table->string('submission_id', 64);
            $table->string('status', 16); // pending | sent | failed | uncertain
            $table->string('provider_message_id', 191)->nullable();
            $table->string('provider_thread_id', 191)->nullable();
            $table->timestamps();

            $table->unique(['email_account_id', 'submission_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('email_submissions');
        Schema::table('email_drafts', function (Blueprint $table) {
            $table->dropUnique(['email_account_id', 'client_key']);
            $table->dropColumn(['client_key', 'revision', 'provider_thread_id', 'in_reply_to', 'reference_ids']);
        });
    }
};
