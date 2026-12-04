<?php

use App\Http\Controllers\Mail\EmailAccountController;
use App\Http\Controllers\Mail\GoogleConnectionController;
use App\Http\Middleware\NoReferrer;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;

Route::redirect('/', '/dashboard')->name('home');

Route::middleware(['auth'])->group(function () {
    Route::get('dashboard', function () {
        return Inertia::render('mail');
    })->name('dashboard');

    // {account} resolves only through the signed-in user's accounts (AppServiceProvider); policies re-check.
    Route::put('email-accounts/order', [EmailAccountController::class, 'reorder'])->name('email-accounts.reorder');
    Route::patch('email-accounts/{account}', [EmailAccountController::class, 'update'])->can('update', 'account')->name('email-accounts.update');
    Route::post('email-accounts/{account}/default', [EmailAccountController::class, 'makeDefault'])->can('update', 'account')->name('email-accounts.default');
    Route::post('email-accounts/{account}/cache', [EmailAccountController::class, 'clearCache'])->can('update', 'account')->middleware('throttle:6,1,mail-cache:')->name('email-accounts.cache');

    // Gmail connection through Google OAuth (connecting mailboxes only, never app sign-in).
    Route::middleware('throttle:10,1,google-connect:')->group(function () {
        Route::post('email-accounts/google', [GoogleConnectionController::class, 'connect'])->name('email-accounts.google');
        Route::post('email-accounts/{account}/reconnect', [GoogleConnectionController::class, 'reconnect'])->can('update', 'account')->name('email-accounts.reconnect');
        Route::post('email-accounts/{account}/upgrade', [GoogleConnectionController::class, 'upgrade'])->can('update', 'account')->name('email-accounts.upgrade');
    });
    Route::get('oauth/google/callback', [GoogleConnectionController::class, 'callback'])
        ->middleware(['throttle:20,1,google-callback:', NoReferrer::class])->name('oauth.google.callback');
    Route::post('email-accounts/{account}/disconnect', [GoogleConnectionController::class, 'disconnect'])->can('update', 'account')->name('email-accounts.disconnect');
    Route::delete('email-accounts/{account}', [GoogleConnectionController::class, 'destroy'])->can('delete', 'account')->name('email-accounts.destroy');
});

require __DIR__.'/mailbox.php';
require __DIR__.'/settings.php';
require __DIR__.'/auth.php';
