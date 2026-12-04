<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('users', function (Blueprint $table) {
            // owner | member. Existing users become members; the owner is created with `php artisan app:create-owner`.
            $table->string('role', 16)->default('member')->after('password')->index();
            // active | disabled. Disabled users cannot sign in and are signed out on their next request.
            $table->string('status', 16)->default('active')->after('role');
        });
    }

    public function down(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropIndex(['role']);
            $table->dropColumn(['role', 'status']);
        });
    }
};
