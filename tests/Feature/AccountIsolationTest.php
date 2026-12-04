<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\EmailAttachment;
use App\Models\EmailDraft;
use App\Models\EmailLabel;
use App\Models\EmailMessage;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

/**
 * Every mailbox record is reachable only by the application user who owns its email account.
 * Other users' IDs return 404 (existence is not confirmed) and change nothing. All data is synthetic.
 */
class AccountIsolationTest extends TestCase
{
    use RefreshDatabase;

    private User $alice;

    private User $mallory;

    private EmailAccount $aliceAccount;

    private EmailMessage $message;

    private EmailDraft $draft;

    private EmailAttachment $attachment;

    private EmailLabel $label;

    protected function setUp(): void
    {
        parent::setUp();

        $this->alice = User::factory()->create();
        $this->mallory = User::factory()->owner()->create(); // even the owner role grants nothing here
        EmailAccount::factory()->for($this->mallory)->create();

        $this->aliceAccount = EmailAccount::factory()->for($this->alice)->create(['is_default' => true, 'nickname' => 'Alice work']);
        $this->message = EmailMessage::factory()->for($this->aliceAccount)->create(['subject' => 'Private subject']);
        $this->draft = EmailDraft::factory()->for($this->aliceAccount)->create(['subject' => 'Private draft']);
        $this->attachment = EmailAttachment::factory()->create([
            'email_account_id' => $this->aliceAccount->id,
            'email_message_id' => $this->message->id,
            'filename' => 'private.pdf',
        ]);
        $this->label = EmailLabel::factory()->for($this->aliceAccount)->create();
    }

    public function test_the_owner_of_the_records_can_read_them()
    {
        $this->actingAs($this->alice);
        $this->getJson("/mail/threads/{$this->message->email_thread_id}")->assertOk()->assertJsonPath('messages.0.subject', 'Private subject');
        $this->getJson("/mail/messages/{$this->message->id}")->assertOk()->assertJsonMissingPath('body_html');
        $this->getJson("/mail/drafts/{$this->draft->id}")->assertOk()->assertJsonPath('subject', 'Private draft');
        $this->getJson("/mail/attachments/{$this->attachment->id}")->assertOk()->assertJsonPath('filename', 'private.pdf');
        $this->getJson("/mail/accounts/{$this->aliceAccount->id}/sync-state")->assertOk();
    }

    public function test_another_user_cannot_read_any_of_them()
    {
        $this->actingAs($this->mallory);
        foreach ([
            "/mail/threads/{$this->message->email_thread_id}",
            "/mail/messages/{$this->message->id}",
            "/mail/drafts/{$this->draft->id}",
            "/mail/attachments/{$this->attachment->id}",
            "/mail/accounts/{$this->aliceAccount->id}/sync-state",
        ] as $url) {
            $response = $this->getJson($url)->assertNotFound();
            $this->assertStringNotContainsString('Private', $response->getContent(), $url);
            $this->assertStringNotContainsString('private.pdf', $response->getContent(), $url);
        }
    }

    public function test_another_user_cannot_change_or_delete_them()
    {
        $this->actingAs($this->mallory);

        $this->patchJson("/mail/drafts/{$this->draft->id}", ['subject' => 'Hacked'])->assertNotFound();
        $this->deleteJson("/mail/drafts/{$this->draft->id}")->assertNotFound();
        $this->putJson("/mail/messages/{$this->message->id}/labels/{$this->label->id}")->assertNotFound();
        $this->patch("/email-accounts/{$this->aliceAccount->id}", ['nickname' => 'Hacked'])->assertNotFound();
        $this->post("/email-accounts/{$this->aliceAccount->id}/default")->assertNotFound();
        $this->put('/email-accounts/order', ['ids' => [$this->aliceAccount->id]])->assertSessionHasErrors('ids');

        $this->assertSame('Private draft', $this->draft->fresh()->subject);
        $this->assertSame('Alice work', $this->aliceAccount->fresh()->nickname);
        $this->assertSame(0, DB::table('email_message_labels')->count());
    }

    public function test_another_users_accounts_never_reach_their_props()
    {
        $this->actingAs($this->mallory)->get('/dashboard')->assertInertia(fn (Assert $page) => $page
            ->has('mailbox.accounts', 1)
            ->where('mailbox.accounts.0.id', fn ($id) => $id !== (string) $this->aliceAccount->id));
    }

    public function test_mailbox_models_do_not_mass_assign_their_account()
    {
        $message = new EmailMessage(['email_account_id' => 999, 'subject' => 'x']);

        $this->assertNull($message->email_account_id);
        $this->assertSame('x', $message->subject);
    }

    public function test_non_numeric_and_unknown_ids_are_not_found()
    {
        $this->actingAs($this->alice);
        $this->getJson('/mail/messages/abc')->assertNotFound();
        $this->getJson('/mail/messages/999999')->assertNotFound();
        $this->getJson("/mail/messages/{$this->message->id} OR 1=1")->assertNotFound();
    }

    public function test_a_label_cannot_be_applied_to_a_message_of_another_account_of_the_same_user()
    {
        $otherAccount = EmailAccount::factory()->for($this->alice)->create();
        $foreignLabel = EmailLabel::factory()->for($otherAccount)->create();

        $this->actingAs($this->alice)->putJson("/mail/messages/{$this->message->id}/labels/{$foreignLabel->id}")->assertStatus(422);
        $this->actingAs($this->alice)->putJson("/mail/messages/{$this->message->id}/labels/{$this->label->id}")->assertNoContent();

        $this->assertSame([$this->label->id], $this->message->labels()->pluck('email_labels.id')->all());
    }

    public function test_the_database_rejects_cross_account_rows_even_without_the_service()
    {
        $otherAccount = EmailAccount::factory()->for($this->alice)->create();
        $foreignLabel = EmailLabel::factory()->for($otherAccount)->create();

        $this->expectException(QueryException::class);
        DB::table('email_message_labels')->insert([
            'email_message_id' => $this->message->id,
            'email_label_id' => $foreignLabel->id,
            'email_account_id' => $this->aliceAccount->id,
        ]);
    }

    public function test_a_message_cannot_point_at_a_thread_of_another_account()
    {
        $otherAccount = EmailAccount::factory()->for($this->alice)->create();

        $this->expectException(QueryException::class);
        EmailMessage::factory()->create(['email_account_id' => $otherAccount->id, 'email_thread_id' => $this->message->email_thread_id]);
    }

    public function test_deleting_a_local_account_removes_only_its_own_cached_records()
    {
        $other = EmailMessage::factory()->for(EmailAccount::factory()->for($this->alice))->create();

        $this->aliceAccount->delete();

        $this->assertNull($this->message->fresh());
        $this->assertNull($this->draft->fresh());
        $this->assertNull($this->attachment->fresh());
        $this->assertNotNull($other->fresh());
    }
}
