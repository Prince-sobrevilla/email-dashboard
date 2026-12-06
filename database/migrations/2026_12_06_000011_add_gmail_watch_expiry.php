<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Gmail push (docs/CONFIGURATION.md, Gmail push): when each account's users.watch registration runs out (Gmail allows 7 days). */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('email_sync_states', function (Blueprint $table) {
            $table->timestamp('watch_expires_at')->nullable()->after('error_reason');
        });
    }

    public function down(): void
    {
        Schema::table('email_sync_states', function (Blueprint $table) {
            $table->dropColumn('watch_expires_at');
        });
    }
};
