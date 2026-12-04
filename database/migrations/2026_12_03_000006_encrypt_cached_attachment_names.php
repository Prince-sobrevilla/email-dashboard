<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Phase 05: attachment filenames are private too and are encrypted at rest (D-036); ciphertext needs TEXT. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('email_attachments', function (Blueprint $table) {
            $table->text('filename')->change();
        });
    }

    public function down(): void
    {
        DB::table('email_attachments')->delete(); // cache only; ciphertext does not fit the old column

        Schema::table('email_attachments', function (Blueprint $table) {
            $table->string('filename')->change();
        });
    }
};
