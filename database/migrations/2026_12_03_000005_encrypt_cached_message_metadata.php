<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Phase 05: cached sender, recipients, subject and snippet are encrypted at rest like bodies (DECISIONS D-036),
 * so the columns become TEXT (ciphertext is longer than the plain value and is not JSON). Additive otherwise:
 * body_cached_at drives body retention. The cache held no rows before this phase.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('email_messages', function (Blueprint $table) {
            $table->text('from_name')->nullable()->change();
            $table->text('from_email')->nullable()->change();
            $table->text('recipients')->nullable()->change();
            $table->timestamp('body_cached_at')->nullable()->after('body_html');
        });
    }

    public function down(): void
    {
        // Ciphertext does not fit the old column types, so the cache (never the Gmail mailbox) is emptied first.
        DB::table('email_threads')->delete();

        Schema::table('email_messages', function (Blueprint $table) {
            $table->dropColumn('body_cached_at');
            $table->string('from_name')->nullable()->change();
            $table->string('from_email')->nullable()->change();
            $table->json('recipients')->nullable()->change();
        });
    }
};
