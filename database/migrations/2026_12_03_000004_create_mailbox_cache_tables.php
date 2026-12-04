<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Local cache of Gmail data. Provider IDs are unique per email account only.
 * Composite foreign keys on (id, email_account_id) make cross-account rows impossible:
 * a message can only belong to a thread, and carry a label, of its own account.
 * Deleting these rows never touches Gmail.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('email_threads', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->constrained()->cascadeOnDelete();
            $table->string('provider_thread_id', 191);
            $table->text('subject')->nullable();
            $table->timestamp('last_message_at')->nullable();
            $table->unsignedInteger('message_count')->default(0);
            $table->timestamps();

            $table->unique(['email_account_id', 'provider_thread_id']);
            $table->unique(['id', 'email_account_id']);
            $table->index(['email_account_id', 'last_message_at']);
        });

        Schema::create('email_messages', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->constrained()->cascadeOnDelete();
            $table->unsignedBigInteger('email_thread_id');
            $table->string('provider_message_id', 191);
            $table->string('from_name')->nullable();
            $table->string('from_email')->nullable();
            $table->json('recipients')->nullable(); // {to: [], cc: [], bcc: []}
            $table->text('subject')->nullable();
            $table->text('snippet')->nullable();
            $table->longText('body_text')->nullable(); // optional cache, encrypted
            $table->longText('body_html')->nullable(); // optional cache, encrypted, sanitized before display (Phase 05)
            $table->timestamp('received_at')->nullable();
            $table->boolean('is_read')->default(false);
            $table->boolean('is_starred')->default(false);
            $table->boolean('has_attachments')->default(false);
            $table->timestamps();

            $table->unique(['email_account_id', 'provider_message_id']);
            $table->unique(['id', 'email_account_id']);
            $table->index(['email_account_id', 'received_at']);
            $table->foreign(['email_thread_id', 'email_account_id'])
                ->references(['id', 'email_account_id'])->on('email_threads')->cascadeOnDelete();
        });

        Schema::create('email_labels', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->constrained()->cascadeOnDelete();
            $table->string('provider_label_id', 191);
            $table->string('name');
            $table->string('type', 16)->default('user'); // system | user
            $table->string('color', 16)->nullable();
            $table->timestamps();

            $table->unique(['email_account_id', 'provider_label_id']);
            $table->unique(['id', 'email_account_id']);
        });

        Schema::create('email_message_labels', function (Blueprint $table) {
            $table->unsignedBigInteger('email_message_id');
            $table->unsignedBigInteger('email_label_id');
            $table->unsignedBigInteger('email_account_id');

            $table->primary(['email_message_id', 'email_label_id']);
            $table->index('email_label_id');
            $table->foreign(['email_message_id', 'email_account_id'])
                ->references(['id', 'email_account_id'])->on('email_messages')->cascadeOnDelete();
            $table->foreign(['email_label_id', 'email_account_id'])
                ->references(['id', 'email_account_id'])->on('email_labels')->cascadeOnDelete();
        });

        Schema::create('email_drafts', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->constrained()->cascadeOnDelete();
            $table->string('provider_draft_id', 191)->nullable();
            $table->json('recipients')->nullable();
            $table->text('subject')->nullable();
            $table->longText('body_html')->nullable(); // encrypted
            $table->string('sync_status', 16)->default('local'); // local | synced | failed
            $table->timestamps();

            $table->unique(['email_account_id', 'provider_draft_id']);
        });

        // Metadata only: attachment contents are streamed from Gmail on demand, never stored.
        Schema::create('email_attachments', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('email_message_id');
            $table->unsignedBigInteger('email_account_id')->index();
            $table->text('provider_attachment_id'); // Gmail attachment IDs are long and not stable across fetches
            $table->string('filename');
            $table->string('mime_type');
            $table->unsignedBigInteger('size')->default(0);
            $table->timestamps();

            $table->foreign(['email_message_id', 'email_account_id'])
                ->references(['id', 'email_account_id'])->on('email_messages')->cascadeOnDelete();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('email_attachments');
        Schema::dropIfExists('email_drafts');
        Schema::dropIfExists('email_message_labels');
        Schema::dropIfExists('email_labels');
        Schema::dropIfExists('email_messages');
        Schema::dropIfExists('email_threads');
    }
};
