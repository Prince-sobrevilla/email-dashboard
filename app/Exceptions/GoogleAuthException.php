<?php

namespace App\Exceptions;

use RuntimeException;

/**
 * A Google authorization or token problem with a fixed, user-safe reason. Messages never contain
 * tokens, codes, client secrets or Google's raw response bodies.
 */
class GoogleAuthException extends RuntimeException
{
    public const MESSAGES = [
        'not_configured' => 'Google sign-in is not configured on this server yet. See docs/GOOGLE_OAUTH_SETUP.md.',
        'state_invalid' => 'This Google sign-in attempt is no longer valid (it expired, was already used, or was started in another session). Please try again.',
        'denied' => 'Google access was not granted, so no account was connected.',
        'exchange_failed' => 'Google did not accept the authorization. Please try again.',
        'identity_invalid' => 'Google returned an account identity that could not be verified. Nothing was connected.',
        'insufficient_scope' => 'Gmail access was not granted. On the Google screen, keep the Gmail permission checked to connect this account.',
        'account_mismatch' => 'You chose a different Google account than the one you are reconnecting. Nothing was changed. Use Add account to connect it separately.',
        'account_missing' => 'That account is no longer in your dashboard. Nothing was changed.',
        'gmail_unavailable' => 'Gmail is not available for this Google account (Gmail may be turned off for it, or the Gmail API is not enabled for this app).',
        'reauth_required' => 'Google authorization for this account expired or was revoked. Reconnect the account.',
        'temporary' => 'Google could not be reached right now. Please try again in a moment.',
        'upgrade_required' => 'This account has read-only Gmail access. Upgrade its permissions to send and organize mail. Nothing was changed.',
        'send_uncertain' => 'Gmail did not confirm whether it accepted this message. Check Sent before sending again.',
    ];

    /**
     * @param  string|null  $detail  safe diagnostic code for the log only (Google error name, failed check);
     *                               never tokens, codes, secrets or email addresses
     */
    public function __construct(public readonly string $reason, ?string $message = null, public readonly ?string $detail = null)
    {
        parent::__construct($message ?? self::MESSAGES[$reason] ?? self::MESSAGES['temporary']);
    }
}
