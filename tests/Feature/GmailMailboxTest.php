<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailMessage;
use App\Models\User;
use App\Services\Mail\MailboxService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Sleep;
use Tests\Concerns\FakesGmailMailbox;
use Tests\TestCase;

/** Phase 05: read-only Gmail mailbox against a synthetic Gmail API. No real mailbox is ever reached. */
class GmailMailboxTest extends TestCase
{
    use FakesGmailMailbox, RefreshDatabase;

    private User $user;

    private EmailAccount $account;

    protected function setUp(): void
    {
        parent::setUp();
        $this->user = User::factory()->create();
        $this->account = $this->gmailAccount($this->user, 'a');
        $this->fakeGmail();
    }

    private function list(array $query = [], ?EmailAccount $account = null)
    {
        return $this->actingAs($this->user)->getJson('/mail/accounts/'.($account ?? $this->account)->id.'/threads?'.http_build_query($query));
    }

    public function test_first_page_has_fifty_rows_and_a_page_token(): void
    {
        $this->fillInbox('a', 120);

        $response = $this->list(['folder' => 'inbox', 'category' => 'primary'])->assertOk();

        $this->assertCount(50, $response->json('threads'));
        $this->assertSame('p50', $response->json('nextPageToken'));
        $this->assertSame("{$this->account->id}:ta00078", $response->json('threads.0.id'));
        $this->assertTrue($response->json('threads.0.unread'));
        $this->assertSame(['inbox'], $response->json('threads.0.folders'));
        $this->assertSame('primary', $response->json('threads.0.category'));
        $this->assertSame('Synthetic Sender', $response->json('threads.0.participants'));
        $this->assertSame('Synthetic snippet a00078 & more', $response->json('threads.0.snippet'));
        $this->assertSame(['listed' => 50, 'cached' => 0, 'fetched' => 50], $response->json('stats'));
        // Never the whole mailbox: one list call and one metadata call per row.
        $this->assertCount(1, $this->gmailCallsMatching('#GET /messages\?#'));
        $this->assertCount(50, $this->gmailCallsMatching('#GET /messages/\w+\?format=metadata#'));
    }

    public function test_next_page_uses_the_page_token_and_ends_without_one(): void
    {
        $this->fillInbox('a', 70);
        $this->list(['folder' => 'inbox'])->assertOk();

        $response = $this->list(['folder' => 'inbox', 'pageToken' => 'p50'])->assertOk();

        $this->assertCount(20, $response->json('threads'));
        $this->assertNull($response->json('nextPageToken'));
    }

    public function test_cached_rows_are_reused_instead_of_refetched(): void
    {
        $this->fillInbox('a', 10);
        $this->list(['folder' => 'inbox'])->assertOk();
        $this->gmailCalls = [];

        $response = $this->list(['folder' => 'inbox'])->assertOk();

        $this->assertSame(['listed' => 10, 'cached' => 10, 'fetched' => 0], $response->json('stats'));
        $this->assertCount(0, $this->gmailCallsMatching('#format=metadata#'));
        $this->assertSame(10, EmailMessage::count(), 'no duplicates');
    }

    public function test_folders_and_labels_map_to_gmail_label_ids(): void
    {
        $this->mailboxes['a']['labels'] = [['Label_7', 'Receipts']];
        $this->addMessages('a', [
            ['s1', 'ts1', ['SENT'], null],
            ['x1', 'tx1', ['SPAM', 'UNREAD'], null],
            ['l1', 'tl1', ['INBOX', 'Label_7', 'CATEGORY_UPDATES'], null],
        ]);
        $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/labels")->assertOk();

        $this->assertSame(["{$this->account->id}:ts1"], array_column($this->list(['folder' => 'sent'])->json('threads'), 'id'));
        $this->assertSame(["{$this->account->id}:tx1"], array_column($this->list(['folder' => 'spam'])->json('threads'), 'id'));
        $this->assertSame(["{$this->account->id}:tl1"], array_column($this->list(['folder' => 'inbox', 'category' => 'updates'])->json('threads'), 'id'));
        $this->assertSame([], $this->list(['folder' => 'inbox', 'category' => 'primary'])->json('threads'));

        $labelId = $this->account->labels()->where('provider_label_id', 'Label_7')->value('id');
        $rows = $this->list(['label' => $labelId])->assertOk()->json('threads');
        $this->assertSame([(string) $labelId], $rows[0]['labelIds']);
        $this->assertNotEmpty($this->gmailCallsMatching('#labelIds=Label_7#'));
        $this->assertNotEmpty($this->gmailCallsMatching('#labelIds=SPAM&includeSpamTrash=true#'));
    }

    public function test_labels_return_gmail_counters_not_cached_counts(): void
    {
        $this->mailboxes['a']['labels'] = [['Label_1', 'Family']];
        $this->fillInbox('a', 7);
        $this->addMessages('a', [['d1', 'td1', ['DRAFT'], null], ['p1', 'tp1', ['INBOX', 'CATEGORY_PROMOTIONS', 'UNREAD'], null]]);

        $response = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/labels")->assertOk();

        $this->assertSame(8, $response->json('counts.inbox'));
        $this->assertSame(7, $response->json('counts.categories.primary'));
        $this->assertSame(1, $response->json('counts.categories.promotions'));
        $this->assertSame(1, $response->json('counts.drafts'));
        $this->assertSame('Family', $response->json('labels.0.name'));
        $this->assertSame(0, EmailMessage::count(), 'counters come from Gmail, nothing was listed');
        $this->assertSame(8, MailboxService::withCachedUnread(collect([$this->account->fresh()]))->first()->unread_count);
    }

    public function test_search_passes_gmail_syntax_and_spans_all_mail(): void
    {
        $this->addMessages('a', [['q1', 'tq1', ['INBOX'], ['subject' => 'Quarterly invoice']], ['q2', 'tq2', [], ['subject' => 'Old invoice']], ['q3', 'tq3', ['INBOX'], null]]);

        $rows = $this->list(['q' => 'invoice'])->assertOk()->json('threads');

        $this->assertCount(2, $rows);
        $this->assertSame([], $this->gmailCallsMatching('#labelIds=#'));
        $this->list(['q' => 'from:someone has:attachment is:unread after:2024/01/01'])->assertOk();
        $this->assertNotEmpty($this->gmailCallsMatching('#q=from%3Asomeone%20has%3Aattachment%20is%3Aunread%20after%3A2024%2F01%2F01#'));
    }

    public function test_one_row_per_conversation(): void
    {
        $this->addMessages('a', [
            ['m1', 'tA', ['INBOX'], ['time' => 1_700_000_100]],
            ['m2', 'tA', ['INBOX', 'UNREAD'], ['time' => 1_700_000_200, 'subject' => 'Re: newest']],
            ['m3', 'tB', ['INBOX'], ['time' => 1_700_000_150]],
        ]);

        $rows = $this->list(['folder' => 'inbox'])->json('threads');

        $this->assertSame(["{$this->account->id}:tA", "{$this->account->id}:tB"], array_column($rows, 'id'));
        $this->assertSame('Re: newest', $rows[0]['subject']);
    }

    public function test_a_page_is_newest_first_even_when_gmail_lists_it_out_of_order(): void
    {
        $this->mailboxes['a']['providerOrder'] = true;
        $this->addMessages('a', [
            ['m1', 't1', ['INBOX', 'UNREAD'], ['time' => 1_700_000_100]],
            ['m2', 't2', ['INBOX', 'UNREAD'], ['time' => 1_700_000_300]],
            ['m3', 't3', ['INBOX', 'UNREAD'], ['time' => 1_700_000_200]],
        ]);

        $rows = $this->list(['folder' => 'all', 'q' => 'is:unread'])->json('threads');

        $this->assertSame(['t2', 't3', 't1'], array_map(fn ($r) => explode(':', $r['id'])[1], $rows));
    }

    public function test_reading_a_thread_returns_sanitized_html_and_does_not_modify_gmail(): void
    {
        $html = '<p onclick="steal()">Hello <b>there</b></p><script>alert(1)</script><img src="https://tracker.example/p.gif"><a href="javascript:alert(1)">x</a>';
        $this->addMessages('a', [['h1', 'th1', ['INBOX', 'UNREAD'], ['contentType' => 'multipart/alternative; boundary=x', 'payload' => [
            'mimeType' => 'multipart/alternative',
            'parts' => [
                ['mimeType' => 'text/plain', 'headers' => [['name' => 'Content-Type', 'value' => 'text/plain; charset=UTF-8']], 'body' => ['data' => self::b64url('Hello there')]],
                ['mimeType' => 'text/html', 'headers' => [['name' => 'Content-Type', 'value' => 'text/html; charset=UTF-8']], 'body' => ['data' => self::b64url($html)]],
            ],
        ]]]]);

        $response = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/th1")->assertOk();

        $body = $response->json('messages.0.html');
        $this->assertStringContainsString('<b>there</b>', $body);
        foreach (['onclick', '<script', 'tracker.example', 'javascript:'] as $bad) {
            $this->assertStringNotContainsString($bad, $body);
        }
        $this->assertSame(1, $response->json('messages.0.remoteImages'));
        $this->assertSame('Hello there', $response->json('messages.0.body'));
        $this->assertTrue($response->json('unread'), 'opening never marks as read');
        foreach ($this->gmailCalls as $call) {
            $this->assertStringContainsString(' GET ', $call, 'read-only: no Gmail writes');
        }
        // Stored bodies are encrypted at rest and never serialized.
        $raw = DB::table('email_messages')->where('provider_message_id', 'h1')->first();
        $this->assertStringNotContainsString('Hello', $raw->body_text.$raw->body_html.$raw->subject.$raw->from_email.$raw->snippet);
        $this->assertArrayNotHasKey('body_html', EmailMessage::first()->toArray());
    }

    public function test_remote_images_load_only_on_request(): void
    {
        $this->addMessages('a', [['i1', 'ti1', ['INBOX'], ['payload' => ['mimeType' => 'text/html', 'body' => ['data' => self::b64url('<img src="https://images.example/logo.png" alt="logo">')]]]]]);

        $blocked = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/ti1")->json('messages.0.html');
        $loaded = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/ti1?images=1")->json('messages.0.html');

        $this->assertStringNotContainsString('images.example', $blocked);
        $this->assertStringContainsString('src="https://images.example/logo.png"', $loaded);
    }

    public function test_cid_images_are_inlined_and_attachments_listed(): void
    {
        $this->mailboxes['a']['attachments'] = ['ATTlogo' => "\x89PNG-synthetic", 'ATTpdf' => '%PDF-synthetic'];
        $this->addMessages('a', [['c1', 'tc1', ['INBOX'], ['contentType' => 'multipart/related', 'payload' => [
            'mimeType' => 'multipart/mixed',
            'parts' => [
                ['mimeType' => 'text/html', 'body' => ['data' => self::b64url('<p>Logo: <img src="cid:logo@x"></p>')]],
                ['mimeType' => 'image/png', 'filename' => 'logo.png', 'headers' => [['name' => 'Content-ID', 'value' => '<logo@x>'], ['name' => 'Content-Disposition', 'value' => 'inline']], 'body' => ['attachmentId' => 'ATTlogo', 'size' => 14]],
                ['mimeType' => 'application/pdf', 'filename' => '../../etc/report "final".pdf', 'body' => ['attachmentId' => 'ATTpdf', 'size' => 14]],
            ],
        ]]]]);

        $response = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/tc1")->assertOk();

        $this->assertStringContainsString('src="data:image/png;base64,'.base64_encode("\x89PNG-synthetic").'"', html_entity_decode($response->json('messages.0.html')));
        $attachments = $response->json('messages.0.attachments');
        $this->assertCount(1, $attachments, 'the inline logo is not listed as a file');
        $this->assertSame('_.._etc_report _final_.pdf', $attachments[0]['filename']);
        $this->assertTrue($response->json('hasAttachments'));
    }

    public function test_attachment_download_is_authorized_and_safe(): void
    {
        $this->mailboxes['a']['attachments'] = ['ATTpdf' => '%PDF-synthetic'];
        $this->addMessages('a', [['f1', 'tf1', ['INBOX'], ['payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'text/plain', 'body' => ['data' => self::b64url('see file')]],
            ['mimeType' => 'text/html', 'filename' => 'page.html', 'body' => ['attachmentId' => 'ATTpdf', 'size' => 14]],
        ]]]]]);
        $id = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/tf1")->json('messages.0.attachments.0.id');

        $response = $this->actingAs($this->user)->get("/mail/accounts/{$this->account->id}/attachments/{$id}?inline=1")->assertOk();

        $this->assertSame('%PDF-synthetic', $response->getContent());
        $this->assertSame('application/octet-stream', $response->headers->get('Content-Type'), 'HTML is never served inline');
        $this->assertStringStartsWith('attachment;', $response->headers->get('Content-Disposition'));
        $this->assertSame('nosniff', $response->headers->get('X-Content-Type-Options'));
        $this->assertSame(0, DB::table('email_attachments')->where('filename', 'like', '%PDF%')->count(), 'contents are never stored');

        // Another user, or the same attachment through another account: 404.
        $other = User::factory()->create();
        $this->actingAs($other)->get("/mail/accounts/{$this->account->id}/attachments/{$id}")->assertNotFound();
        $second = $this->gmailAccount($this->user, 'b');
        $this->actingAs($this->user)->get("/mail/accounts/{$second->id}/attachments/{$id}")->assertNotFound();
        $this->actingAs($this->user)->get("/mail/accounts/{$this->account->id}/attachments/999999")->assertNotFound();
        $this->actingAs($this->user)->get("/mail/accounts/{$this->account->id}/attachments/abc")->assertNotFound();
    }

    public function test_images_are_previewed_inline_only_for_safe_types(): void
    {
        $this->mailboxes['a']['attachments'] = ['ATTsvg' => '<svg onload="alert(1)"/>', 'ATTpng' => "\x89PNG"];
        $this->addMessages('a', [['g1', 'tg1', ['INBOX'], ['payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'image/svg+xml', 'filename' => 'a.svg', 'body' => ['attachmentId' => 'ATTsvg', 'size' => 5]],
            ['mimeType' => 'image/png', 'filename' => 'b.png', 'body' => ['attachmentId' => 'ATTpng', 'size' => 5]],
        ]]]]]);
        $ids = array_column($this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/tg1")->json('messages.0.attachments'), 'id');

        $svg = $this->actingAs($this->user)->get("/mail/accounts/{$this->account->id}/attachments/{$ids[0]}?inline=1");
        $png = $this->actingAs($this->user)->get("/mail/accounts/{$this->account->id}/attachments/{$ids[1]}?inline=1");

        $this->assertSame('application/octet-stream', $svg->headers->get('Content-Type'));
        $this->assertSame('image/png', $png->headers->get('Content-Type'));
        $this->assertStringStartsWith('inline;', $png->headers->get('Content-Disposition'));
        $this->assertStringContainsString('sandbox', $png->headers->get('Content-Security-Policy'));
    }

    public function test_attachment_ids_stay_valid_when_the_conversation_is_opened_again(): void
    {
        $this->mailboxes['a']['attachments'] = ['ATTpdf' => '%PDF-synthetic'];
        $this->addMessages('a', [['r1', 'tr1', ['INBOX'], ['payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'application/pdf', 'filename' => 'a.pdf', 'body' => ['attachmentId' => 'ATTpdf', 'size' => 14]],
        ]]]]]);
        $url = "/mail/accounts/{$this->account->id}/threads/tr1";
        $first = $this->actingAs($this->user)->getJson($url)->json('messages.0.attachments.0.id');

        $second = $this->actingAs($this->user)->getJson($url)->json('messages.0.attachments.0.id');

        $this->assertSame($first, $second);
        $this->actingAs($this->user)->get("/mail/accounts/{$this->account->id}/attachments/{$first}")->assertOk();
        $this->assertSame(1, EmailAttachment::count());
    }

    public function test_oversized_attachment_is_refused_before_download(): void
    {
        config(['mailbox.attachment_max_bytes' => 10]);
        $this->mailboxes['a']['attachments'] = ['ATTbig' => str_repeat('x', 50)];
        $this->addMessages('a', [['o1', 'to1', ['INBOX'], ['payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'application/zip', 'filename' => 'big.zip', 'body' => ['attachmentId' => 'ATTbig', 'size' => 50]],
        ]]]]]);
        $id = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/to1")->json('messages.0.attachments.0.id');
        $this->gmailCalls = [];

        $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/attachments/{$id}")->assertStatus(410);
        $this->assertSame([], $this->gmailCallsMatching('#/attachments/#'));
    }

    public function test_gone_attachment_is_410(): void
    {
        $this->addMessages('a', [['z1', 'tz1', ['INBOX'], ['payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'application/zip', 'filename' => 'a.zip', 'body' => ['attachmentId' => 'ATTgone', 'size' => 5]],
        ]]]]]);
        $id = $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/tz1")->json('messages.0.attachments.0.id');

        $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/attachments/{$id}")->assertStatus(410);
    }

    public function test_accounts_are_isolated(): void
    {
        $this->fillInbox('a', 3);
        $mine = $this->gmailAccount($this->user, 'b');
        $this->fillInbox('b', 2);
        $stranger = User::factory()->create();

        $a = $this->list(['folder' => 'inbox'])->json('threads');
        $b = $this->list(['folder' => 'inbox'], $mine)->json('threads');

        $this->assertCount(3, $a);
        $this->assertCount(2, $b);
        $this->assertSame([(string) $mine->id], array_values(array_unique(array_column($b, 'accountId'))));
        $this->assertCount(2, $this->gmailCallsMatching('#^b GET /messages/#'), 'account b used its own credentials');
        $this->actingAs($stranger)->getJson("/mail/accounts/{$this->account->id}/threads")->assertNotFound();
        $this->actingAs($stranger)->getJson("/mail/accounts/{$this->account->id}/labels")->assertNotFound();
        $this->actingAs($stranger)->getJson("/mail/accounts/{$this->account->id}/threads/ta00001")->assertNotFound();
    }

    public function test_a_label_of_another_account_is_rejected(): void
    {
        $other = $this->gmailAccount($this->user, 'b');
        $this->mailboxes['b']['labels'] = [['Label_9', 'Other']];
        $this->actingAs($this->user)->getJson("/mail/accounts/{$other->id}/labels")->assertOk();
        $foreignLabel = $other->labels()->where('provider_label_id', 'Label_9')->value('id');

        $this->list(['label' => $foreignLabel])->assertNotFound();
    }

    public function test_invalid_ids_never_reach_gmail(): void
    {
        $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/..%2Fprofile")->assertNotFound();
        $this->list(['pageToken' => 'p1&q=x'])->assertUnprocessable();
        $this->list(['folder' => 'secret'])->assertUnprocessable();

        $this->assertSame([], $this->gmailCallsMatching('#profile#'));
    }

    public function test_rate_limits_are_retried_with_backoff(): void
    {
        $this->fillInbox('a', 3);
        $this->failGmail('a', '#^GET /messages$#', [429, 503], ['error' => ['code' => 429, 'status' => 'RESOURCE_EXHAUSTED']]);

        $this->list(['folder' => 'inbox'])->assertOk()->assertJsonCount(3, 'threads');

        Sleep::assertSleptTimes(2);
    }

    public function test_persistent_failure_is_a_temporary_error_without_details(): void
    {
        $this->failGmail('a', '#^GET /messages$#', [500, 500, 500], ['error' => ['code' => 500, 'message' => 'internal secret detail']]);

        $response = $this->list(['folder' => 'inbox'])->assertStatus(503);

        $this->assertSame('temporary', $response->json('reason'));
        $this->assertStringNotContainsString('secret', $response->getContent());
    }

    public function test_partial_metadata_failures_are_reported(): void
    {
        $this->fillInbox('a', 4);
        $this->failGmail('a', '#^GET /messages/a00004$#', [500, 500, 500, 500, 500]);

        $response = $this->list(['folder' => 'inbox'])->assertOk();

        $this->assertCount(3, $response->json('threads'));
        $this->assertTrue($response->json('partial'));
    }

    public function test_expired_authorization_asks_for_reconnect(): void
    {
        $this->failGmail('a', '#^GET /messages$#', [401, 401], ['error' => ['code' => 401]]);
        config(['services.google.client_id' => 'id', 'services.google.client_secret' => 'secret', 'services.google.redirect' => 'http://127.0.0.1:8000/oauth/google/callback']);
        $this->account->credential->forceFill(['refresh_token' => null])->save();

        $response = $this->list(['folder' => 'inbox'])->assertStatus(409);

        $this->assertSame('reauth_required', $response->json('reason'));
        $this->assertSame('reauth_required', $this->account->fresh()->status);
    }

    public function test_a_failing_account_does_not_affect_another(): void
    {
        $second = $this->gmailAccount($this->user, 'b');
        $this->fillInbox('b', 2);
        $this->failGmail('a', '#^GET /messages$#', [503, 503, 503]);

        $this->list(['folder' => 'inbox'])->assertStatus(503);
        $this->list(['folder' => 'inbox'], $second)->assertOk()->assertJsonCount(2, 'threads');
        $this->assertSame('connected', $second->fresh()->status);
    }

    public function test_disconnected_account_is_refused(): void
    {
        $this->account->forceFill(['status' => 'disconnected'])->save();

        $this->list(['folder' => 'inbox'])->assertStatus(409);
        $this->assertSame([], $this->gmailCalls);
    }

    public function test_history_sync_applies_label_changes_and_deletions_then_advances_the_cursor(): void
    {
        $this->fillInbox('a', 3);
        $this->list(['folder' => 'inbox'])->assertOk(); // records history id 1000
        $this->assertSame('1000', $this->account->syncState()->first()->history_id);

        $this->mailboxes['a']['historyId'] = '1010';
        $this->mailboxes['a']['history'] = [
            ['id' => '1001', 'labelsRemoved' => [['message' => ['id' => 'a00001', 'threadId' => 'ta00001', 'labelIds' => ['INBOX', 'CATEGORY_PERSONAL']], 'labelIds' => ['UNREAD']]]],
            ['id' => '1002', 'labelsAdded' => [['message' => ['id' => 'a00002', 'threadId' => 'ta00002', 'labelIds' => ['INBOX', 'STARRED', 'UNREAD']], 'labelIds' => ['STARRED']]]],
            ['id' => '1003', 'messagesDeleted' => [['message' => ['id' => 'a00003', 'threadId' => 'ta00003']]]],
        ];
        unset($this->mailboxes['a']['messages']['a00003']);

        $this->list(['folder' => 'inbox', 'fresh' => 1])->assertOk();

        $this->assertTrue(EmailMessage::where('provider_message_id', 'a00001')->first()->is_read);
        $this->assertTrue(EmailMessage::where('provider_message_id', 'a00002')->first()->is_starred);
        $this->assertNull(EmailMessage::where('provider_message_id', 'a00003')->first());
        $this->assertSame('1010', $this->account->syncState()->first()->history_id);
    }

    public function test_expired_history_resets_the_cache_and_starts_again(): void
    {
        $this->fillInbox('a', 2);
        $this->list(['folder' => 'inbox'])->assertOk();
        $this->mailboxes['a']['historyExpired'] = true;
        $this->mailboxes['a']['historyId'] = '5000';

        $response = $this->list(['folder' => 'inbox', 'fresh' => 1])->assertOk();

        $this->assertSame('reset', $response->json('sync'));
        $this->assertSame('5000', $this->account->syncState()->first()->history_id);
        $this->assertSame(2, $response->json('stats.fetched'), 'expired history revalidates visible metadata without deleting encrypted rows');
    }

    public function test_cursor_does_not_move_when_a_history_page_fails(): void
    {
        $this->fillInbox('a', 1);
        $this->list(['folder' => 'inbox'])->assertOk();
        // Page one succeeds, page two keeps failing: nothing may be applied and the cursor must stay.
        $this->mailboxes['a']['historyPages'] = [
            ['history' => [['id' => '1001', 'messagesDeleted' => [['message' => ['id' => 'a00001', 'threadId' => 'ta00001']]]]], 'historyId' => '1100'],
            null,
        ];

        $this->list(['folder' => 'inbox', 'fresh' => 1])->assertOk()->assertJsonPath('stale', true);

        $this->assertSame('1000', $this->account->syncState()->first()->history_id);
        $this->assertNotNull(EmailMessage::where('provider_message_id', 'a00001')->first(), 'page one was not applied');
        $this->assertSame('error', $this->account->syncState()->first()->status);
    }

    public function test_concurrent_sync_is_skipped_while_locked(): void
    {
        $lock = Cache::lock("mailbox:sync:{$this->account->id}", 60);
        $lock->get();

        $this->assertSame('busy', app(MailboxService::class)->sync($this->account));
        $lock->release();
    }

    public function test_large_mailbox_only_loads_the_requested_page(): void
    {
        $this->fillInbox('a', 2000);

        $start = microtime(true);
        $response = $this->list(['folder' => 'inbox'])->assertOk();

        $this->assertCount(50, $response->json('threads'));
        $this->assertSame(50, EmailMessage::count());
        $this->assertSame(2000, $response->json('estimate'));
        $this->assertLessThan(10, microtime(true) - $start);
    }

    public function test_prune_removes_old_bodies_and_stale_rows_only(): void
    {
        $this->fillInbox('a', 2);
        $this->list(['folder' => 'inbox'])->assertOk();
        $this->actingAs($this->user)->getJson("/mail/accounts/{$this->account->id}/threads/ta00001")->assertOk();
        EmailMessage::where('provider_message_id', 'a00001')->update(['body_cached_at' => now()->subDays(30)]);
        EmailMessage::where('provider_message_id', 'a00002')->update(['updated_at' => now()->subDays(60)]);
        $this->gmailCalls = [];

        $this->artisan('app:prune-mail-cache')->assertSuccessful();

        $kept = EmailMessage::where('provider_message_id', 'a00001')->first();
        $this->assertNull($kept->body_text);
        $this->assertNull(EmailMessage::where('provider_message_id', 'a00002')->first());
        $this->assertSame([], $this->gmailCalls, 'Gmail is never touched');
    }

    public function test_draft_html_is_sanitized_on_save(): void
    {
        $draft = $this->account->drafts()->create(['body_html' => '<p>Hi</p><img src=x onerror="alert(1)"><script>alert(2)</script><a href="javascript:x">l</a>']);

        $stored = $draft->fresh()->body_html;

        $this->assertStringContainsString('<p>Hi</p>', $stored);
        foreach (['onerror', '<script', 'javascript:'] as $bad) {
            $this->assertStringNotContainsString($bad, $stored);
        }

        $this->actingAs($this->user)->patchJson("/mail/drafts/{$draft->id}", ['body_html' => '<b onmouseover="x()">bold</b>'])->assertOk()
            ->assertJsonPath('bodyHtml', '<b>bold</b>');
    }
}
