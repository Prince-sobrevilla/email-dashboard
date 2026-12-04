<?php

use App\Http\Controllers\Mail\GmailComposeController;
use App\Http\Controllers\Mail\GmailMailboxController;
use App\Http\Controllers\Mail\MailboxRecordController;
use App\Http\Controllers\Mail\SyncStatusController;
use Illuminate\Support\Facades\Route;

/*
| Cached mailbox records (JSON). Every parameter is bound through the signed-in user's own email
| accounts (AppServiceProvider), so another user's ID is a 404; the `can` checks are a second layer.
*/
Route::middleware('auth')->prefix('mail')->name('mail.')->controller(MailboxRecordController::class)->group(function () {
    Route::get('accounts/{account}/sync-state', 'syncState')->can('view', 'account')->name('sync-state');
    Route::get('threads/{thread}', 'thread')->can('view', 'thread')->name('threads.show');
    Route::get('messages/{message}', 'message')->can('view', 'message')->name('messages.show');
    Route::put('messages/{message}/labels/{label}', 'attachLabel')->can('update', 'message')->name('messages.labels.attach');
    Route::delete('messages/{message}/labels/{label}', 'detachLabel')->can('update', 'message')->name('messages.labels.detach');
    Route::get('drafts/{draft}', 'draft')->can('view', 'draft')->name('drafts.show');
    Route::patch('drafts/{draft}', 'updateDraft')->can('update', 'draft')->name('drafts.update');
    Route::delete('drafts/{draft}', 'destroyDraft')->can('delete', 'draft')->name('drafts.destroy');
    Route::get('attachments/{attachment}', 'attachment')->can('view', 'attachment')->name('attachments.show');
});

/*
| Live Gmail mailbox (Phase 05, read-only). Same binding rules; throttled per user so a stuck client cannot
| burn the account's Gmail quota.
*/
Route::middleware(['auth', 'throttle:240,1,mail-read:'])->prefix('mail/accounts/{account}')->name('mail.gmail.')->controller(GmailMailboxController::class)->group(function () {
    Route::get('labels', 'labels')->can('view', 'account')->name('labels');
    Route::get('threads', 'index')->can('view', 'account')->name('threads');
    Route::post('threads/search', 'index')->can('view', 'account')->name('search');
    Route::get('threads/{gmailThread}', 'thread')->where('gmailThread', '[A-Za-z0-9_-]{1,128}')->can('view', 'account')->name('thread');
    Route::get('attachments/{attachment}', 'attachment')->can('view', 'account')->middleware('throttle:60,1,mail-attachment:')->name('attachment');
});

/*
| Changes to Gmail (Phase 06, gmail.modify): conversation actions, drafts and sending. Same binding rules; the
| sending account is always the one in the URL, bound through the signed-in user.
*/
Route::middleware(['auth', 'throttle:120,1,mail-write:'])->prefix('mail/accounts/{account}')->name('mail.gmail.')->controller(GmailComposeController::class)->group(function () {
    Route::post('threads/actions', 'actions')->can('update', 'account')->middleware('throttle:60,1,mail-actions:')->name('actions');
    Route::post('drafts', 'saveDraft')->can('update', 'account')->name('drafts.save');
    Route::get('drafts/{gmailMessage}', 'openDraft')->where('gmailMessage', '[A-Za-z0-9_-]{1,128}')->can('view', 'account')->name('drafts.open');
    Route::delete('drafts/{clientKey}', 'discardDraft')->where('clientKey', '[A-Za-z0-9_-]{8,64}')->can('update', 'account')->name('drafts.discard');
    Route::post('send', 'send')->can('update', 'account')->middleware('throttle:20,1,mail-send:')->name('send');
});

Route::middleware(['auth', 'throttle:60,1,mail-upload:'])->prefix('mail/uploads')->name('mail.uploads.')->controller(GmailComposeController::class)->group(function () {
    Route::post('/', 'upload')->name('store');
    Route::delete('{upload}', 'deleteUpload')->where('upload', '[0-9a-f-]{36}')->name('destroy');
});

/*
| Background sync status and notifications (Phase 08). The status poll reads only this app's database and cache, so
| open tabs never add Gmail calls; Sync Now queues jobs instead of calling Gmail in the request.
*/
Route::middleware('auth')->prefix('mail')->name('mail.')->controller(SyncStatusController::class)->group(function () {
    Route::get('sync-status', 'status')->middleware('throttle:120,1,mail-status:')->name('sync-status');
    Route::get('notifications', 'index')->middleware('throttle:60,1,mail-status:')->name('notifications');
    Route::post('notifications/read', 'markRead')->middleware('throttle:60,1,mail-status:')->name('notifications.read');
    Route::post('sync', 'syncNow')->middleware('throttle:6,1,mail-sync-now:')->name('sync-now');
});
