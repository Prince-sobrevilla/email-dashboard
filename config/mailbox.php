<?php

/*
| Gmail mailbox (Phases 05-06). See docs/EMAIL_SYNC.md, docs/MAILBOX_ACTIONS.md, docs/EMAIL_COMPOSER.md and docs/PERFORMANCE.md.
*/
return [
    // Rows per page ("Load more" fetches the next page through Gmail's page token). Gmail allows up to 500.
    'page_size' => (int) env('MAILBOX_PAGE_SIZE', 50),
    // Unified streams prefetch a small page; two browser workers, ten metadata reads each.
    'unified_page_size' => 20,
    'unified_concurrency' => 10,

    // Parallel Gmail requests per account when fetching message headers or label counters. Measured live:
    // 50 headers take ~4.8 s at 10 in flight, ~2.5 s at 25, ~1.9 s at 50 (docs/PERFORMANCE.md). A metadata get
    // costs 5 quota units, so a page is ~250 units over ~2 s, inside Gmail's 250 units/s per-user limit; 429s retry.
    'concurrency' => (int) env('MAILBOX_CONCURRENCY', 50),

    // Adaptive throttling: a round with 429/rate-limit answers halves the account's concurrency (not below
    // min_concurrency) for throttle_seconds. Global lanes cap how many parallel chunks run in the whole app.
    'min_concurrency' => (int) env('MAILBOX_MIN_CONCURRENCY', 5),
    'throttle_seconds' => (int) env('MAILBOX_THROTTLE_SECONDS', 300),
    'global_lanes' => (int) env('MAILBOX_GLOBAL_LANES', 4),

    // How header pages are fetched: 'pool' (parallel HTTP requests) or 'batch' (Gmail batch endpoint, up to
    // 50 calls per HTTP request). Quota is the same either way; see docs/PERFORMANCE.md for the comparison.
    'fetch_mode' => env('MAILBOX_FETCH_MODE', 'pool'),

    // Mailbox actions (Phase 06): parallel thread changes per account, and the most conversations per request.
    'action_concurrency' => (int) env('MAILBOX_ACTION_CONCURRENCY', 10),
    'max_bulk' => 100,

    // Outgoing mail: Gmail's limit for attachments sent directly is 25 MB in total. Uploads wait in private
    // storage (storage/app/private/mail-uploads) until sent or discarded, and are pruned after upload_ttl_hours.
    'outgoing_attachment_max_bytes' => 25 * 1024 * 1024,
    'upload_ttl_hours' => 24,
    // Total size of one user's uploaded, not yet sent attachments (four full messages).
    'upload_user_max_bytes' => 100 * 1024 * 1024,

    // Server-level safety switch for background sync (Phase 08, docs/BACKGROUND_SYNC.md). Off unless the .env turns it
    // on: the scheduler queues nothing, workers refuse queued jobs, Sync Now is refused. A user's own sync setting can
    // never override it. Reading mail and the manual refresh button still work.
    'background_sync' => (bool) env('EMAIL_BACKGROUND_SYNC_ENABLED', false),

    // Gmail push through Google Cloud Pub/Sub (docs/CONFIGURATION.md, Gmail push): new mail is synced within seconds instead of at the
    // next scheduled check. Needs background sync on and all three set: full topic and pull-subscription names, and the
    // path to a service-account key file allowed to pull from the subscription. Unset: scheduled sync only.
    'push' => [
        'topic' => env('GMAIL_PUSH_TOPIC'),
        'subscription' => env('GMAIL_PUSH_SUBSCRIPTION'),
        'credentials' => env('GMAIL_PUSH_CREDENTIALS'),
    ],

    // Incremental (history) sync runs at most this often per account on reads; manual refresh always runs it.
    'sync_interval_seconds' => (int) env('MAILBOX_SYNC_INTERVAL', 15),

    // History pages (500 changes each) applied per sync before giving up and starting the cache afresh.
    'max_history_pages' => 5,

    // Label lists and Gmail's unread counters are cached this long (manual refresh skips the cache).
    'label_cache_seconds' => 300,
    'count_cache_seconds' => 60,

    // Retention (app:prune-mail-cache, daily): decrypted bodies are kept this many days after opening,
    // header rows this many days after they were last listed. Gmail itself is never touched.
    'body_retention_days' => (int) env('MAILBOX_BODY_RETENTION_DAYS', 7),
    'metadata_retention_days' => (int) env('MAILBOX_METADATA_RETENTION_DAYS', 30),

    // Inline (cid:) images embedded into the reader: per image and per conversation.
    'inline_image_max_bytes' => 1_500_000,
    'inline_images_per_thread' => 20,

    // Attachments are streamed from Gmail and never stored; Gmail's own limit is 25 MB.
    'attachment_max_bytes' => 35_000_000,

    // Log timing and Gmail request counts per mailbox request (no content). See docs/PERFORMANCE.md.
    'perf_log' => (bool) env('MAILBOX_PERF_LOG', true),
];
