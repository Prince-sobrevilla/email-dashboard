<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('mail_list_cache', function (Blueprint $table) {
            $table->id();
            $table->foreignId('email_account_id')->constrained('email_accounts')->cascadeOnDelete();
            $table->string('cache_key', 64);
            $table->longText('payload');
            $table->timestamp('checked_at')->nullable();
            $table->timestamps();
            $table->unique(['email_account_id', 'cache_key']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('mail_list_cache');
    }
};
