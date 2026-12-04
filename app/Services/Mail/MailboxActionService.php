<?php

namespace App\Services\Mail;

use App\Exceptions\GoogleAuthException;
use App\Models\EmailAccount;
use App\Models\EmailLabel;

/**
 * Conversation actions on one account's Gmail (gmail.modify). Every change goes to Gmail first; the local cache is
 * then updated from Gmail's own answer (the complete label list of each message), never guessed. Bulk requests
 * report success or failure per conversation. Nothing is ever deleted permanently: "Delete" moves to Trash.
 */
class MailboxActionService
{
    /** action => Gmail change. Trash and restore use Gmail's own trash/untrash (Trash empties itself after 30 days). */
    public const ACTIONS = [
        'read' => ['op' => 'modify', 'remove' => ['UNREAD']],
        'unread' => ['op' => 'modify', 'add' => ['UNREAD']],
        'star' => ['op' => 'modify', 'add' => ['STARRED']],
        'unstar' => ['op' => 'modify', 'remove' => ['STARRED']],
        'archive' => ['op' => 'modify', 'remove' => ['INBOX']],
        'unarchive' => ['op' => 'modify', 'add' => ['INBOX']],
        'trash' => ['op' => 'trash'],
        'restore' => ['op' => 'untrash'],
        'spam' => ['op' => 'modify', 'add' => ['SPAM'], 'remove' => ['INBOX']],
        'notSpam' => ['op' => 'modify', 'add' => ['INBOX'], 'remove' => ['SPAM']],
        'label' => ['op' => 'modify'],
        'unlabel' => ['op' => 'modify'],
    ];

    public function __construct(private GmailProvider $gmail, private MailboxService $mailbox) {}

    /**
     * @param  list<string>  $threadIds  Gmail thread IDs of this account
     * @return array{results: list<array{id: string, ok: bool, error?: string, unread?: bool, starred?: bool, folders?: list<string>, labelIds?: list<string>}>, succeeded: int, failed: int}
     */
    public function apply(EmailAccount $account, array $threadIds, string $action, ?EmailLabel $label = null): array
    {
        if (! $account->canModify()) {
            throw new GoogleAuthException('upgrade_required');
        }
        $change = self::ACTIONS[$action];
        if ($action === 'label' || $action === 'unlabel') {
            $change[$action === 'label' ? 'add' : 'remove'] = [$label->provider_label_id];
        }

        $answers = $this->gmail->changeThreads($account, array_fill_keys(array_values(array_unique($threadIds)), $change), (int) config('mailbox.action_concurrency'));
        // Gmail's untrash takes a conversation out of Trash but not back into the inbox; "Restore to inbox" does both.
        if ($action === 'restore' && ($restored = array_keys(array_filter($answers, fn ($a) => $a['ok'])))) {
            $answers = array_replace($answers, $this->gmail->changeThreads($account, array_fill_keys($restored, ['op' => 'modify', 'add' => ['INBOX']]), (int) config('mailbox.action_concurrency')));
        }

        $changed = [];
        foreach ($answers as $answer) {
            if ($answer['ok']) {
                array_push($changed, ...$answer['messages']);
            }
        }
        if ($changed !== []) {
            $this->mailbox->reconcileLabels($account, $changed);
        }

        $userLabels = $account->labels()->where('type', 'user')->pluck('id', 'provider_label_id');
        $results = [];
        foreach ($answers as $threadId => $answer) {
            $id = "{$account->id}:{$threadId}";
            if (! $answer['ok']) {
                $results[] = ['id' => $id, 'ok' => false, 'error' => match (true) {
                    $answer['status'] === 404 => 'This conversation is no longer in Gmail.',
                    $answer['status'] === 0, $answer['status'] >= 429 => 'Gmail did not answer in time. Try again.',
                    default => 'Gmail refused this change.',
                }];

                continue;
            }
            $labels = array_unique(array_merge(...array_map(fn ($m) => $m['labelIds'], $answer['messages']) ?: [[]]));
            $results[] = [
                'id' => $id,
                'ok' => true,
                'unread' => in_array('UNREAD', $labels, true),
                'starred' => in_array('STARRED', $labels, true),
                'folders' => array_keys(array_filter(['inbox' => 'INBOX', 'sent' => 'SENT', 'drafts' => 'DRAFT', 'spam' => 'SPAM', 'trash' => 'TRASH'], fn ($l) => in_array($l, $labels, true))),
                'labelIds' => array_values(array_map('strval', array_filter(array_map(fn ($l) => $userLabels[$l] ?? null, $labels)))),
            ];
        }
        $ok = count(array_filter($results, fn ($r) => $r['ok']));

        return ['results' => $results, 'succeeded' => $ok, 'failed' => count($results) - $ok];
    }
}
