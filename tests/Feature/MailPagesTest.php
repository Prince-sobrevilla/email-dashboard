<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

class MailPagesTest extends TestCase
{
    use RefreshDatabase;

    public function test_home_redirects_to_the_dashboard()
    {
        $this->get('/')->assertRedirect('/dashboard');
    }

    public function test_dashboard_renders_the_mail_page()
    {
        $this->actingAs(User::factory()->create())
            ->get('/dashboard')
            ->assertInertia(fn (Assert $page) => $page->component('mail'));
    }

    public function test_settings_pages_require_login()
    {
        $this->get('/settings/accounts')->assertRedirect('/login');
        $this->get('/settings/mail')->assertRedirect('/login');
    }

    public function test_settings_pages_render_for_signed_in_users()
    {
        $user = User::factory()->create();

        $this->actingAs($user)->get('/settings')->assertRedirect('/settings/accounts');
        $this->actingAs($user)->get('/settings/accounts')->assertInertia(fn (Assert $page) => $page->component('settings/accounts'));
        $this->actingAs($user)->get('/settings/mail')->assertInertia(fn (Assert $page) => $page->component('settings/mail'));
    }
}
