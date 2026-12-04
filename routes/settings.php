<?php

use App\Http\Controllers\Settings\AccessController;
use App\Http\Controllers\Settings\PasswordController;
use App\Http\Controllers\Settings\PreferencesController;
use App\Http\Controllers\Settings\ProfileController;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;

Route::middleware('auth')->group(function () {
    Route::redirect('settings', 'settings/accounts');

    Route::get('settings/accounts', fn () => Inertia::render('settings/accounts'))->name('accounts.settings');
    Route::get('settings/mail', fn () => Inertia::render('settings/mail'))->name('mail.settings');
    Route::patch('settings/preferences', [PreferencesController::class, 'update'])->name('preferences.update');

    Route::middleware('can:manage-access')->group(function () {
        Route::get('settings/access', [AccessController::class, 'index'])->name('access.index');
        Route::post('settings/invitations', [AccessController::class, 'storeInvitation'])->name('invitations.store');
        Route::delete('settings/invitations/{invitation}', [AccessController::class, 'revokeInvitation'])->name('invitations.revoke');
        Route::patch('settings/users/{user}', [AccessController::class, 'updateUser'])->name('users.update');
    });

    Route::get('settings/profile', [ProfileController::class, 'edit'])->name('profile.edit');
    Route::patch('settings/profile', [ProfileController::class, 'update'])->name('profile.update');
    Route::delete('settings/profile', [ProfileController::class, 'destroy'])->name('profile.destroy');

    Route::get('settings/password', [PasswordController::class, 'edit'])->name('password.edit');
    Route::put('settings/password', [PasswordController::class, 'update'])->name('password.update');

    Route::get('settings/appearance', function () {
        return Inertia::render('settings/appearance');
    })->name('appearance');
});
