<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailMessage;
use App\Models\User;
use App\Services\Mail\GmailProvider;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

/** Phase 06: mailbox actions, drafts and sending against a synthetic Gmail. Never touches a real mailbox. */
class GmailComposeTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    private User $user;

    private EmailAccount $account;

    protected function setUp(): void
    {
        parent::setUp();
        // A fresh folder per test: on Windows, Storage::fake() re-creating the same path right after deleting it can fail.
        $root = storage_path('framework/testing/disks/compose-'.bin2hex(random_bytes(6)));
        Storage::set('local', Storage::createLocalDriver(['root' => $root]));
        $this->beforeApplicationDestroyed(fn () => File::deleteDirectory($root));
        $this->user = User::factory()->create();
        $this->account = $this->gmailAccount($this->user, 'a', ['email' => 'owner-a@example.test', 'display_name' => 'Owner A'], modify: true);
        $this->fakeGmail();
        $this->actingAs($this->user);
    }

    private function act(array $threadIds, string $action, array $extra = [], ?EmailAccount $account = null)
    {
        return $this->postJson('/mail/accounts/'.($account ?? $this->account)->id.'/threads/actions', ['threadIds' => $threadIds, 'action' => $action, ...$extra]);
    }

    private function compose(array $overrides = []): array
    {
        return array_merge(['mode' => 'new', 'to' => [['name' => 'Rae', 'email' => 'rae@example.test']], 'cc' => [], 'bcc' => [],
            'subject' => 'Synthetic subject', 'html' => '<p>Hello</p>', 'plainText' => false, 'attachments' => []], $overrides);
    }

    private function send(array $overrides = [], string $submission = 'sub-0000000000000001', ?EmailAccount $account = null)
    {
        return $this->postJson('/mail/accounts/'.($account ?? $this->account)->id.'/send', ['submissionId' => $submission, ...$this->compose($overrides)]);
    }

    private function saveDraft(int $revision, array $overrides = [], string $key = 'draftkey-1')
    {
        return $this->postJson("/mail/accounts/{$this->account->id}/drafts", ['clientKey' => $key, 'revision' => $revision, ...$this->compose($overrides)]);
    }

    private function sentRaw(int $i = 0): string
    {
        return $this->mailboxes['a']['sent'][$i]['raw'];
    }

    /** Lists the inbox once so the conversations are cached locally. */
    private function cacheInbox(): void
    {
        $this->getJson("/mail/accounts/{$this->account->id}/threads?folder=inbox")->assertOk();
    }

    // ---- Permissions --------------------------------------------------------------------------

    public function test_read_only_account_cannot_change_mail_or_send(): void
    {
        $readOnly = $this->gmailAccount($this->user, 'b');
        $this->addMessages('b', [['m1', 't1', ['INBOX', 'UNREAD'], []]]);

        $this->act(['t1'], 'read', account: $readOnly)->assertStatus(403)->assertJsonPath('reason', 'upgrade_required');
        $this->send(account: $readOnly)->assertStatus(403);
        $this->postJson("/mail/accounts/{$readOnly->id}/drafts", ['clientKey' => 'draftkey-1', 'revision' => 1, ...$this->compose()])->assertStatus(403);

        $this->assertSame([], $this->gmailCallsMatching('/^b (POST|PUT|DELETE)/'));
        $this->assertContains('UNREAD', $this->mailboxes['b']['messages']['m1']['labelIds']);
    }

    public function test_gmail_refusing_a_change_marks_the_account_read_only_but_keeps_it_connected(): void
    {
        $this->addMessages('a', [['m1', 't1', ['INBOX'], []]]);
        $this->failGmail('a', '#POST /threads/t1/modify#', [403], ['error' => ['code' => 403, 'errors' => [['reason' => 'insufficientPermissions']]]]);

        $this->act(['t1'], 'archive')->assertStatus(403)->assertJsonPath('reason', 'upgrade_required');

        $this->account->refresh();
        $this->assertSame('connected', $this->account->status);
        $this->assertFalse($this->account->canModify());
    }

    // ---- Mailbox actions ----------------------------------------------------------------------

    public static function actions(): array
    {
        return [
            'read' => ['read', ['INBOX', 'UNREAD'], ['INBOX'], ['unread' => false]],
            'unread' => ['unread', ['INBOX'], ['INBOX', 'UNREAD'], ['unread' => true]],
            'star' => ['star', ['INBOX'], ['INBOX', 'STARRED'], ['starred' => true]],
            'unstar' => ['unstar', ['INBOX', 'STARRED'], ['INBOX'], ['starred' => false]],
            'archive' => ['archive', ['INBOX'], [], ['folders' => []]],
            'move to inbox' => ['unarchive', [], ['INBOX'], ['folders' => ['inbox']]],
            'trash' => ['trash', ['INBOX'], ['TRASH'], ['folders' => ['trash']]],
            'restore to inbox' => ['restore', ['TRASH'], ['INBOX'], ['folders' => ['inbox']]],
            'spam' => ['spam', ['INBOX'], ['SPAM'], ['folders' => ['spam']]],
            'not spam' => ['notSpam', ['SPAM'], ['INBOX'], ['folders' => ['inbox']]],
        ];
    }

    #[DataProvider('actions')]
    public function test_action_changes_gmail_and_reconciles_the_cache(string $action, array $before, array $after, array $expect): void
    {
        $this->addMessages('a', [['m1', 't1', $before, []], ['m2', 't1', $before, ['time' => 1_700_000_100]]]);
        $this->getJson("/mail/accounts/{$this->account->id}/threads?folder=all")->assertOk();
        $this->getJson("/mail/accounts/{$this->account->id}/threads?folder=spam")->assertOk();
        $this->getJson("/mail/accounts/{$this->account->id}/threads?folder=trash")->assertOk();

        $result = $this->act(['t1'], $action)->assertOk()->json();

        $this->assertSame([1, 0], [$result['succeeded'], $result['failed']]);
        foreach ($expect as $field => $value) {
            $this->assertSame($value, $result['results'][0][$field], $field);
        }
        sort($after);
        foreach (['m1', 'm2'] as $id) {
            $labels = $this->mailboxes['a']['messages'][$id]['labelIds'];
            sort($labels);
            $this->assertSame($after, $labels);
            $cached = EmailMessage::where('provider_message_id', $id)->with('labels')->sole();
            $this->assertEqualsCanonicalizing($after, $cached->labels->pluck('provider_label_id')->all());
            $this->assertSame(! in_array('UNREAD', $after, true), $cached->is_read);
        }
        $this->assertSame([], $this->gmailCallsMatching('#DELETE /messages|/batchDelete|/messages/\w+/delete#'), 'nothing is ever deleted permanently');
    }

    public function test_labels_are_applied_and_removed_only_with_the_accounts_own_labels(): void
    {
        $this->mailboxes['a']['labels'] = [['Label_1', 'Projects']];
        $this->addMessages('a', [['m1', 't1', ['INBOX'], []]]);
        $this->getJson("/mail/accounts/{$this->account->id}/labels")->assertOk();
        $this->cacheInbox();
        $label = $this->account->labels()->where('provider_label_id', 'Label_1')->sole();

        $this->act(['t1'], 'label', ['labelId' => $label->id])->assertOk()->assertJsonPath('results.0.labelIds', [(string) $label->id]);
        $this->assertContains('Label_1', $this->mailboxes['a']['messages']['m1']['labelIds']);
        $this->act(['t1'], 'unlabel', ['labelId' => $label->id])->assertOk()->assertJsonPath('results.0.labelIds', []);
        $this->assertNotContains('Label_1', $this->mailboxes['a']['messages']['m1']['labelIds']);

        $other = $this->gmailAccount($this->user, 'b', modify: true);
        $foreignLabel = $other->labels()->create(['provider_label_id' => 'Label_9', 'name' => 'Other', 'type' => 'user']);
        $this->act(['t1'], 'label', ['labelId' => $foreignLabel->id])->assertNotFound();
        $system = $this->account->labels()->where('provider_label_id', 'INBOX')->sole();
        $this->act(['t1'], 'label', ['labelId' => $system->id])->assertNotFound();
    }

    public function test_bulk_action_reports_partial_failures_per_conversation(): void
    {
        $this->fillInbox('a', 5);
        $this->cacheInbox();
        $ids = array_map(fn ($i) => sprintf('ta%05x', $i), range(1, 5));
        $this->failGmail('a', '#POST /threads/ta00003/modify#', [400, 400, 400, 400], ['error' => ['code' => 400, 'status' => 'FAILED_PRECONDITION']]);

        $result = $this->act([...$ids, 'tgone'], 'read')->assertOk()->json();

        $this->assertSame([4, 2], [$result['succeeded'], $result['failed']]);
        $byId = collect($result['results'])->keyBy('id');
        $this->assertFalse($byId["{$this->account->id}:ta00003"]['ok']);
        $this->assertSame('This conversation is no longer in Gmail.', $byId["{$this->account->id}:tgone"]['error']);
        $this->assertContains('UNREAD', $this->mailboxes['a']['messages']['a00003']['labelIds']);
        $this->assertNotContains('UNREAD', $this->mailboxes['a']['messages']['a00001']['labelIds']);
    }

    public function test_actions_retry_throttled_requests_and_lower_concurrency(): void
    {
        $this->fillInbox('a', 3);
        $this->failGmail('a', '#POST /threads/ta00002/modify#', [429]);

        $result = $this->act(['ta00001', 'ta00002', 'ta00003'], 'archive')->assertOk()->json();

        $this->assertSame(3, $result['succeeded']);
        $this->assertSame(5, Cache::get("mailbox:throttle:{$this->account->id}"), 'adaptive throttling halves concurrency (floor 5)');
    }

    public function test_actions_are_isolated_per_user_and_account(): void
    {
        $intruder = User::factory()->create();
        $this->addMessages('a', [['m1', 't1', ['INBOX', 'UNREAD'], []]]);

        $this->actingAs($intruder)->postJson("/mail/accounts/{$this->account->id}/threads/actions", ['threadIds' => ['t1'], 'action' => 'read'])->assertNotFound();
        $this->actingAs($intruder)->postJson("/mail/accounts/{$this->account->id}/send", ['submissionId' => 'sub-0000000000000009', ...$this->compose()])->assertNotFound();

        $this->assertContains('UNREAD', $this->mailboxes['a']['messages']['m1']['labelIds']);
        $this->assertSame([], $this->mailboxes['a']['sent']);
        $this->actingAs($this->user);
        $this->act(['../t1'], 'read')->assertUnprocessable();
        $this->act(['t1'], 'delete')->assertUnprocessable();
    }

    // ---- Sending --------------------------------------------------------------------------------

    public function test_sends_from_the_bound_account_with_cc_bcc_and_both_bodies(): void
    {
        $this->send([
            'from' => 'someone-else@example.test',
            'cc' => [['name' => '', 'email' => 'cc@example.test'], ['name' => 'Dup', 'email' => 'RAE@example.test']],
            'bcc' => [['name' => '', 'email' => 'hidden@example.test']],
            'html' => '<p>Hi <b>there</b></p><script>alert(1)</script><img src="https://t.example/p.gif">',
        ])->assertOk()->assertJsonPath('status', 'sent');

        $raw = $this->sentRaw();
        $this->assertStringContainsString('From: Owner A <owner-a@example.test>', $raw);
        $this->assertStringNotContainsString('someone-else', $raw);
        $this->assertSame('Rae <rae@example.test>', self::mimeHeader($raw, 'To'));
        $this->assertSame('cc@example.test', self::mimeHeader($raw, 'Cc'), 'duplicates of To are dropped');
        $this->assertSame('hidden@example.test', self::mimeHeader($raw, 'Bcc'));
        $this->assertStringContainsString('multipart/alternative', $raw);
        $this->assertStringContainsString('Content-Type: text/plain', $raw);
        $this->assertStringNotContainsString('<script', $raw);
        $this->assertStringNotContainsString('t.example', $raw);
        $this->assertSame('sub-0000000000000001', self::mimeHeader($raw, 'X-Email-Dashboard-Submission'));
    }

    public function test_plain_text_message_has_no_html_part(): void
    {
        $this->send(['plainText' => true, 'html' => 'Line one<br>Line two'])->assertOk();

        $this->assertStringNotContainsString('text/html', $this->sentRaw());
        $this->assertStringContainsString("Line one\r\nLine two", quoted_printable_decode($this->sentRaw()));
    }

    public function test_recipients_are_validated_and_cannot_inject_headers(): void
    {
        $this->send(['to' => [['name' => 'X', 'email' => 'not-an-address']]])->assertUnprocessable();
        $this->send(['to' => [['name' => 'X', 'email' => "a@example.test\r\nBcc: evil@example.test"]]])->assertUnprocessable();
        $this->send(['to' => [], 'cc' => [], 'bcc' => []], 'sub-0000000000000002')->assertUnprocessable();
        $this->send(['subject' => "Hi\r\nBcc: evil@example.test", 'to' => [['name' => "Rae\r\nBcc: evil@example.test", 'email' => 'rae@example.test']]], 'sub-0000000000000003')->assertOk();

        $this->assertCount(1, $this->mailboxes['a']['sent']);
        $this->assertNull(self::mimeHeader($this->sentRaw(), 'Bcc'));
    }

    public function test_empty_subject_and_body_are_allowed(): void
    {
        $this->send(['subject' => '', 'html' => ''])->assertOk()->assertJsonPath('status', 'sent');
    }

    public function test_same_submission_is_sent_only_once(): void
    {
        $first = $this->send()->assertOk()->json();
        $second = $this->send()->assertOk()->json();

        $this->assertSame($first, $second);
        $this->assertCount(1, $this->mailboxes['a']['sent']);
        $this->assertCount(1, $this->gmailCallsMatching('#POST /messages/send#'));
    }

    public function test_ambiguous_failure_is_never_retried_and_is_reconciled_with_sent(): void
    {
        $this->failGmail('a', '#POST /messages/send#', [503]);

        $this->send()->assertStatus(202)->assertJsonPath('status', 'uncertain');
        $this->assertCount(1, $this->gmailCallsMatching('#POST /messages/send#'), 'not retried');

        // Not in Sent: still uncertain, and still not sent again.
        $this->send()->assertStatus(202)->assertJsonPath('status', 'uncertain');
        $this->assertCount(1, $this->gmailCallsMatching('#POST /messages/send#'));

        // Gmail had accepted it after all: the repeat finds it instead of sending a second copy.
        $this->addMessages('a', [['sx1', 'tsx1', ['SENT'], []]]);
        $this->mailboxes['a']['messages']['sx1']['payload']['headers'][] = ['name' => 'X-Email-Dashboard-Submission', 'value' => 'sub-0000000000000001'];
        $this->send()->assertOk()->assertJsonPath('status', 'sent')->assertJsonPath('id', 'sx1');
        $this->assertCount(1, $this->gmailCallsMatching('#POST /messages/send#'));
    }

    public function test_definite_failure_can_be_sent_again(): void
    {
        $this->failGmail('a', '#POST /messages/send#', [400], ['error' => ['code' => 400, 'status' => 'INVALID_ARGUMENT']]);

        $this->send()->assertStatus(502);
        $this->send()->assertOk()->assertJsonPath('status', 'sent');
        $this->assertCount(1, $this->mailboxes['a']['sent']);
    }

    public function test_send_refused_before_reaching_gmail_can_use_the_same_submission_again(): void
    {
        $this->send(['attachments' => ['upload:00000000-0000-4000-8000-000000000000']])->assertUnprocessable();
        $this->assertSame('failed', $this->account->submissions()->sole()->status);

        $this->send()->assertOk()->assertJsonPath('status', 'sent');
        $this->assertCount(1, $this->mailboxes['a']['sent']);
    }

    public function test_reply_stays_in_the_conversation_with_threading_headers(): void
    {
        $this->addMessages('a', [['m1', 't1', ['INBOX'], ['from' => 'Rae <rae@example.test>']]]);
        $this->mailboxes['a']['messages']['m1']['payload']['headers'][] = ['name' => 'Message-ID', 'value' => '<orig-1@example.test>'];
        $this->mailboxes['a']['messages']['m1']['payload']['headers'][] = ['name' => 'References', 'value' => '<root@example.test>'];
        $this->cacheInbox();

        $this->send(['mode' => 'reply', 'subject' => 'Re: Synthetic', 'source' => "{$this->account->id}:m1"])->assertOk()->assertJsonPath('threadId', 't1');

        $raw = $this->sentRaw();
        $this->assertSame('<orig-1@example.test>', self::mimeHeader($raw, 'In-Reply-To'));
        $this->assertSame('<root@example.test> <orig-1@example.test>', self::mimeHeader($raw, 'References'));
    }

    public function test_reply_all_never_includes_the_sending_account(): void
    {
        $this->send(['mode' => 'replyAll', 'cc' => [['name' => 'Me', 'email' => 'OWNER-A@example.test'], ['name' => '', 'email' => 'sam@example.test']]])->assertOk();

        $this->assertSame('sam@example.test', self::mimeHeader($this->sentRaw(), 'Cc'));
    }

    public function test_reply_source_must_belong_to_the_user(): void
    {
        $stranger = $this->gmailAccount(User::factory()->create(), 'b', modify: true);
        $this->addMessages('b', [['m9', 't9', ['INBOX'], []]]);
        $this->getJson("/mail/accounts/{$stranger->id}/threads?folder=inbox")->assertNotFound();
        $this->actingAs($stranger->user)->getJson("/mail/accounts/{$stranger->id}/threads?folder=inbox")->assertOk();
        $this->actingAs($this->user);

        $this->send(['mode' => 'reply', 'source' => "{$stranger->id}:m9"])->assertUnprocessable();
        $this->assertSame([], $this->mailboxes['a']['sent']);
    }

    public function test_forward_attaches_the_original_file_and_uploads_are_owner_only(): void
    {
        $this->addMessages('a', [['m1', 't1', ['INBOX'], ['payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'text/plain', 'body' => ['data' => self::b64url('see file')]],
            ['mimeType' => 'application/pdf', 'filename' => 'report.pdf', 'body' => ['attachmentId' => 'ATT1', 'size' => 9]],
        ]]]]]);
        $this->mailboxes['a']['attachments']['ATT1'] = 'PDF-BYTES';
        $this->cacheInbox();
        $this->getJson("/mail/accounts/{$this->account->id}/threads/t1")->assertOk();
        $original = EmailAttachment::sole();

        $upload = $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('notes.txt', 'NOTE-BYTES')])->assertCreated()->json();
        $this->assertSame(['notes.txt', 'text/plain', 10], [$upload['filename'], $upload['mimeType'], $upload['size']]);

        $this->send(['mode' => 'forward', 'attachments' => ["att:{$original->id}", "upload:{$upload['id']}"]])->assertOk();

        $raw = $this->sentRaw();
        $this->assertStringContainsString(base64_encode('PDF-BYTES'), $raw);
        $this->assertStringContainsString(base64_encode('NOTE-BYTES'), $raw);
        $this->assertStringContainsString('filename=report.pdf', $raw);
        $this->assertSame([], Storage::disk('local')->allFiles('mail-uploads'), 'uploads are removed once sent');

        $other = $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('b.txt', 'B')])->json();
        $this->actingAs(User::factory()->create());
        $intruder = $this->gmailAccount(auth()->user(), 'c', modify: true);
        $this->send(['attachments' => ["upload:{$other['id']}"]], 'sub-0000000000000005', $intruder)->assertUnprocessable();
        $this->send(['attachments' => ["att:{$original->id}"]], 'sub-0000000000000006', $intruder)->assertUnprocessable();
    }

    public function test_dangerous_or_oversized_uploads_are_refused(): void
    {
        $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('setup.exe', 'MZ')])->assertUnprocessable();
        $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('../../evil.js', 'x')])->assertUnprocessable();
        $this->postJson('/mail/uploads', ['file' => UploadedFile::fake()->create('big.bin', 26 * 1024)])->assertUnprocessable();

        $ok = $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('../../a.txt', 'x')])->assertCreated()->json();
        $this->assertSame('a.txt', $ok['filename'], 'no path survives');
        $this->assertSame(["mail-uploads/{$this->user->id}/{$ok['id']}"], Storage::disk('local')->allFiles('mail-uploads'), 'stored under a random name');
        $this->delete("/mail/uploads/{$ok['id']}")->assertNoContent();
        $this->assertSame([], Storage::disk('local')->allFiles('mail-uploads'));
    }

    public function test_pending_uploads_per_user_are_capped(): void
    {
        config(['mailbox.upload_user_max_bytes' => 10]);
        $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('a.txt', 'aaaaaa')])->assertCreated();
        $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('b.txt', 'bbbbbb')])->assertUnprocessable();
    }

    public function test_total_attachment_size_is_limited(): void
    {
        $a = $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('a.txt', 'aaaaaa')])->json();
        $b = $this->post('/mail/uploads', ['file' => UploadedFile::fake()->createWithContent('b.txt', 'bbbbbb')])->json();
        config(['mailbox.outgoing_attachment_max_bytes' => 10]);

        $this->send(['attachments' => ["upload:{$a['id']}", "upload:{$b['id']}"]])->assertUnprocessable();
        $this->assertSame([], $this->mailboxes['a']['sent']);
    }

    // ---- Drafts ---------------------------------------------------------------------------------

    public function test_autosave_creates_one_gmail_draft_and_ignores_older_revisions(): void
    {
        $this->saveDraft(1, ['subject' => 'First'])->assertOk()->assertJsonPath('status', 'saved');
        $this->saveDraft(3, ['subject' => 'Third'])->assertOk()->assertJsonPath('revision', 3);
        $this->saveDraft(2, ['subject' => 'Second (late)'])->assertOk()->assertJsonPath('status', 'stale');

        $this->assertCount(1, $this->mailboxes['a']['drafts']);
        $this->assertSame('Third', self::mimeHeader(array_values($this->mailboxes['a']['drafts'])[0]['raw'], 'Subject'));
        $this->assertCount(1, $this->gmailCallsMatching('#POST /drafts\?#'));
        $this->assertCount(1, $this->gmailCallsMatching('#PUT /drafts/#'));
    }

    public function test_draft_create_with_lost_answer_is_found_again_instead_of_duplicated(): void
    {
        $this->failGmail('a', '#POST /drafts#', [503]);
        $this->saveDraft(1)->assertStatus(503);
        $this->assertSame('uncertain', $this->account->drafts()->sole()->sync_status);
        $this->assertCount(1, $this->gmailCallsMatching('#POST /drafts#'), 'the lost create is not retried');

        // Gmail had in fact created it (its answer was lost): a draft tagged with this composer's key exists.
        $lost = app(GmailProvider::class)->saveDraft($this->account, null, "X-Email-Dashboard-Draft: draftkey-1\r\nSubject: Lost\r\n\r\nbody", null);

        $this->saveDraft(2, ['subject' => 'Recovered'])->assertOk()->assertJsonPath('draftId', $lost['id']);
        $this->assertCount(1, $this->mailboxes['a']['drafts'], 'no second draft');
        $this->assertSame('Recovered', self::mimeHeader($this->mailboxes['a']['drafts'][$lost['id']]['raw'], 'Subject'));
        $this->assertSame('draftkey-1', self::mimeHeader($this->mailboxes['a']['drafts'][$lost['id']]['raw'], 'X-Email-Dashboard-Draft'));
    }

    public function test_draft_create_that_never_happened_is_created_on_the_next_save(): void
    {
        $this->failGmail('a', '#POST /drafts#', [503]);
        $this->saveDraft(1)->assertStatus(503);

        $this->saveDraft(2)->assertOk()->assertJsonPath('status', 'saved');
        $this->assertCount(1, $this->mailboxes['a']['drafts']);
        $this->assertSame('synced', $this->account->drafts()->sole()->sync_status);
    }

    public function test_draft_deleted_in_gmail_is_created_again(): void
    {
        $this->saveDraft(1)->assertOk();
        $this->mailboxes['a']['drafts'] = [];

        $this->saveDraft(2)->assertOk()->assertJsonPath('status', 'saved');

        $this->assertCount(1, $this->mailboxes['a']['drafts']);
    }

    public function test_draft_html_is_sanitized_before_reaching_gmail(): void
    {
        $this->saveDraft(1, ['html' => '<p onclick="x()">Hi</p><script>bad()</script>'])->assertOk();

        $raw = quoted_printable_decode(array_values($this->mailboxes['a']['drafts'])[0]['raw']);
        $this->assertStringNotContainsString('script', $raw);
        $this->assertStringNotContainsString('onclick', $raw);
    }

    public function test_discard_removes_the_gmail_draft_only(): void
    {
        $this->addMessages('a', [['m1', 't1', ['INBOX'], []]]);
        $this->saveDraft(1)->assertOk();

        $this->deleteJson("/mail/accounts/{$this->account->id}/drafts/draftkey-1")->assertOk();

        $this->assertSame([], $this->mailboxes['a']['drafts']);
        $this->assertArrayHasKey('m1', $this->mailboxes['a']['messages']);
        $this->assertSame(0, $this->account->drafts()->count());
    }

    public function test_existing_gmail_draft_opens_and_saves_back_to_the_same_draft(): void
    {
        $this->saveDraft(1, ['subject' => 'Kept', 'bcc' => [['name' => '', 'email' => 'b@example.test']]], 'draftkey-old')->assertOk();
        $this->account->drafts()->delete(); // as after a reload in another browser: only Gmail has it
        $draftId = array_key_first($this->mailboxes['a']['drafts']);
        $messageId = $this->mailboxes['a']['drafts'][$draftId]['messageId'];

        $opened = $this->getJson("/mail/accounts/{$this->account->id}/drafts/{$messageId}")->assertOk()->json();

        $this->assertSame(['Kept', 'new', [['name' => '', 'email' => 'b@example.test']]], [$opened['subject'], $opened['mode'], $opened['bcc']]);
        $this->postJson("/mail/accounts/{$this->account->id}/drafts", ['clientKey' => $opened['id'], 'revision' => $opened['revision'] + 1, ...$this->compose(['subject' => 'Edited'])])->assertOk();
        $this->assertSame([$draftId], array_keys($this->mailboxes['a']['drafts']));
        $this->assertSame('Edited', self::mimeHeader($this->mailboxes['a']['drafts'][$draftId]['raw'], 'Subject'));
    }

    public function test_sending_a_saved_draft_sends_that_draft(): void
    {
        $this->saveDraft(1, ['subject' => 'Draft'])->assertOk();

        $this->send(['clientKey' => 'draftkey-1', 'subject' => 'Final'])->assertOk()->assertJsonPath('status', 'sent');

        $this->assertSame([], $this->mailboxes['a']['drafts']);
        $this->assertCount(1, $this->gmailCallsMatching('#POST /drafts/send#'));
        $this->assertSame('Final', self::mimeHeader($this->sentRaw(), 'Subject'));
        $this->assertSame(['sent'], $this->account->drafts()->pluck('sync_status')->all());

        // An autosave that arrives after Send must not bring the message back as a draft.
        $this->saveDraft(9, ['subject' => 'Late'])->assertOk()->assertJsonPath('status', 'stale');
        $this->assertSame([], $this->mailboxes['a']['drafts']);
    }

    public function test_drafts_are_isolated_between_accounts(): void
    {
        $other = $this->gmailAccount($this->user, 'b', modify: true);
        $this->saveDraft(1)->assertOk();

        $this->deleteJson("/mail/accounts/{$other->id}/drafts/draftkey-1")->assertOk();

        $this->assertCount(1, $this->mailboxes['a']['drafts'], 'a key from account A means nothing in account B');
        $this->getJson("/mail/accounts/{$other->id}/drafts/".$this->mailboxes['a']['drafts'][array_key_first($this->mailboxes['a']['drafts'])]['messageId'])->assertNotFound();
    }

    // ---- Performance ----------------------------------------------------------------------------

    public function test_batch_mode_fetches_the_same_rows_in_fewer_http_requests(): void
    {
        $this->fillInbox('a', 60);
        config(['mailbox.fetch_mode' => 'batch']);

        $rows = $this->getJson("/mail/accounts/{$this->account->id}/threads?folder=inbox")->assertOk()->json('threads');

        $this->assertCount(50, $rows);
        $this->assertCount(50, $this->gmailCallsMatching('#^a BATCH /messages/#'));
        $this->assertSame([], $this->gmailCallsMatching('#^a GET /messages/\w+\?#'));
    }

    public function test_throttled_reads_lower_the_accounts_concurrency_for_a_while(): void
    {
        $this->fillInbox('a', 20);
        $this->failGmail('a', '#GET /messages/a00007#', [429]);

        $rows = $this->getJson("/mail/accounts/{$this->account->id}/threads?folder=inbox")->assertOk()->json('threads');

        $this->assertCount(20, $rows, 'the throttled request was retried');
        $this->assertSame(25, Cache::get("mailbox:throttle:{$this->account->id}"));
    }
}
