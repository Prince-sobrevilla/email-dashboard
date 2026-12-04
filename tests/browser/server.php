<?php

// Isolated browser server: built assets, never the development Vite hot file or database.
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Foundation\Vite;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;

require __DIR__.'/../../vendor/autoload.php';
$app = require __DIR__.'/../../bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();
$connection = config('database.default');
if (! str_ends_with((string) config("database.connections.{$connection}.database"), '_testing')) {
    throw new RuntimeException('Browser server requires a *_testing database.');
}
// Browser scenarios intercept synthetic mailbox responses; any missed interception must never reach Google.
Http::preventStrayRequests();
$public = realpath(__DIR__.'/../../public');
$file = realpath($public.(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/'));
if ($file && str_starts_with($file, $public.DIRECTORY_SEPARATOR) && is_file($file)) {
    return false;
}
$app->make(Vite::class)->useHotFile(__DIR__.'/unused.hot');
$app->handleRequest(Request::capture());
