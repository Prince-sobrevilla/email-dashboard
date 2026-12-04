<?php

namespace Tests;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Sleep;
use RuntimeException;

abstract class TestCase extends BaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // Feature tests check server responses, not built assets; without this they fail
        // whenever public/build is missing, stale, or being rewritten by `npm run build`.
        $this->withoutVite();

        // Gmail retry backoff must not slow tests down; tests that check delays assert on the fake.
        Sleep::fake();

        // No test may reach a real server (Gmail, Google OAuth), whatever the environment says: an HTTP call without a
        // matching fake fails the test instead of leaving the machine.
        Http::preventStrayRequests();
    }

    /**
     * RefreshDatabase wipes every table. Refuse unless the target is in-memory SQLite or a database
     * whose name ends in "_testing", so a misconfigured environment can never wipe development data.
     */
    protected function setUpTraits()
    {
        if (in_array(RefreshDatabase::class, class_uses_recursive(static::class), true)) {
            $connection = config('database.default');
            $database = (string) config("database.connections.{$connection}.database");

            if ($database !== ':memory:' && ! str_ends_with($database, '_testing')) {
                throw new RuntimeException("Refusing to refresh database \"{$database}\": tests only run on :memory: or a *_testing database.");
            }
        }

        return parent::setUpTraits();
    }
}
