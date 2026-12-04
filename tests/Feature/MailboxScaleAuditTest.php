<?php

namespace Tests\Feature;

use App\Models\EmailAccount;
use App\Models\User;
use App\Services\Mail\MailboxService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

class MailboxScaleAuditTest extends TestCase
{
    use RefreshDatabase;

    public static function sizes(): array
    {
        return [[10], [25], [50], [100]];
    }

    #[DataProvider('sizes')]
    public function test_warm_bootstrap_is_local_scoped_and_has_bounded_queries(int $size): void
    {
        $user = User::factory()->create();
        $foreign = EmailAccount::factory()->create();
        $key = hash('sha256', json_encode(['inbox', 'primary', null, '', true, null, null]));
        foreach (EmailAccount::factory()->for($user)->count($size)->create() as $account) {
            $rows = [];
            for ($n = 1; $n <= 50; $n++) {
                $rows[] = ['id' => "{$account->id}:t{$n}", 'accountId' => (string) $account->id,
                    'subject' => 'Synthetic audit row', 'lastMessageAt' => now()->subMinutes($n)->toIso8601String()];
            }
            $account->mailListCaches()->create(['cache_key' => $key, 'payload' => ['threads' => $rows]]);
            $account->mailListCaches()->create(['cache_key' => 'labels', 'payload' => ['counts' => ['inbox' => 999999]]]);
        }
        $foreign->mailListCaches()->create(['cache_key' => $key, 'payload' => ['threads' => [['id' => 'foreign']]]]);
        DB::flushQueryLog();
        DB::enableQueryLog();
        memory_reset_peak_usage();
        $startMemory = memory_get_usage(true);
        $start = hrtime(true);
        $data = app(MailboxService::class)->bootstrap($user);
        $queries = count(DB::getQueryLog());
        DB::disableQueryLog();
        echo PHP_EOL, json_encode(['synthetic' => true, 'accounts' => $size, 'warm_bootstrap_ms' => round((hrtime(true) - $start) / 1e6, 2),
            'queries' => $queries, 'rows' => array_sum(array_map(fn ($p) => count($p['threads']), $data['pages'])),
            'json_bytes' => strlen(json_encode($data)), 'process_peak_kib' => memory_get_peak_usage(true) / 1024,
            'peak_delta_kib' => (memory_get_peak_usage(true) - $startMemory) / 1024]), PHP_EOL;
        $this->assertCount($size, $data['pages']);
        $this->assertCount($size, $data['counts']);
        $this->assertArrayNotHasKey((string) $foreign->id, $data['pages']);
        $this->assertLessThanOrEqual(4, $queries, 'Warm inbox bootstrap must not query each account separately.');
        Http::assertNothingSent();
    }
}
