# Configuration

Use your own `.env`; `.env.example` contains placeholders only. Do not reuse a maintainer's client, database, mail or cloud credentials. Keep the application key and old decryption keys out of Git.

| Setting | Local evaluation |
|---|---|
| `APP_URL` | `http://127.0.0.1:8000` (must agree with OAuth redirect host). |
| `APP_KEY` | Generated once for the new installation; protected separate backup. |
| `DB_*` | Your empty MariaDB database and dedicated least-privilege account. |
| `EMAIL_BACKGROUND_SYNC_ENABLED` | `false`; server gate for automatic work. |
| `EMAIL_DEMO_MODE` | `false` for real Gmail; `true` only for synthetic local preview. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Web application OAuth client. |
| `GOOGLE_REDIRECT_URI` | `http://127.0.0.1:8000/oauth/google/callback` for this setup. |
| `MAIL_MAILER` | Default `log` is development-only and does not deliver reset messages. |
| `QUEUE_CONNECTION`, `CACHE_STORE`, `SESSION_DRIVER` | Database-backed by default; migrations create their tables. |

## Google OAuth setup

1. In [Google Cloud Console](https://console.cloud.google.com/), create/select your own project and enable **Gmail API**.
2. Configure Google Auth Platform branding, audience and contact details. For external testing, add the exact Google accounts you intend to authorize as test users. Workspace policy can restrict access.
3. Configure the scopes requested by `GoogleOAuthService::SCOPES`: `openid`, `email`, `profile`, `https://www.googleapis.com/auth/gmail.modify`. Do not add the permanent-delete `mail.google.com` scope.
4. Create an OAuth client of type **Web application**. Add the exact authorized redirect URI shown above. `localhost` and `127.0.0.1`, different ports and HTTP/HTTPS are different redirect URIs. No browser-side Google API key is needed.
5. Put the client ID/secret and redirect URI directly into your `.env`. Run `php artisan config:clear` if configuration was cached. Do not post a downloaded client JSON, screenshot or secret in an issue.
6. Sign in using your Email Dashboard account, choose Add Account and continue to Google's consent screen. This connects a mailbox, not an application login. Reconnecting must verify the same Google identity; existing grants may need upgrading for sending/actions.

Only connect accounts you own or are authorized to operate. Explicit mailbox browsing can call Gmail even with automatic synchronization disabled. Opening messages may retrieve bodies/attachments through the app; beta evaluation with real data is a deliberate live operation.

`gmail.modify` is a restricted scope. Review [Google's classification](https://developers.google.com/workspace/gmail/api/auth/scopes) and [verification requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), including exceptions, testing limits/token expiry, consent and privacy-policy obligations. This release does not promise approval, permanent test tokens or exemption from assessments.

## Synchronization

Keep `EMAIL_BACKGROUND_SYNC_ENABLED=false` during initial setup. User preferences cannot override it. Local status polling continues to read database state; it does not activate Gmail jobs. Explicit browsing/manual view refresh remain possible.

If you later intentionally enable background operation in your own installation, first arrange supervised workers, scheduler, backups and quota monitoring. Sync jobs have a 240 s timeout; documented worker timeout is 300 s and database reservation retry-after is 360 s. Use one worker attempt; never automatically retry ambiguous sends. Windows lacks pcntl deadline enforcement, and production multi-worker/crash recovery behavior is not certified. Restart long-lived workers after configuration changes; editing `.env` does not revoke already loaded process configuration.

## Gmail push (optional, near real-time)

With background sync on, new mail normally appears at the next scheduled check (30 s to 15 min). Gmail push makes it appear within a few seconds: Gmail announces each change (mailbox address and a history number only, never mail) on a Google Cloud Pub/Sub topic, `php artisan app:gmail-push` pulls those notices and queues the normal sync for that account at once, and open tabs check the local database every 3 s. Scheduled sync keeps running as the fallback, at most every 10 minutes per account while push is configured; push-triggered syncs use their own `push` queue, worked before scheduled ones. No extra Gmail permission is requested; Pub/Sub use at this volume is within Google's free tier.

Setup, in the Google Cloud project that holds your OAuth client:

1. Enable the **Cloud Pub/Sub API**.
2. Create a topic, for example `gmail-push`. Its full name is `projects/PROJECT_ID/topics/gmail-push`.
3. On the topic's permissions, add the principal `gmail-api-push@system.gserviceaccount.com` with the role **Pub/Sub Publisher** (this is Gmail's own publisher).
4. Create a **Pull** subscription on that topic, for example `gmail-push-app`.
5. Create a service account (for example `gmail-push-puller`), grant it **Pub/Sub Subscriber** on that subscription only, and add a JSON key. Save the key file under `storage/app/private/` (ignored by Git) and never share or commit it.
6. In `.env` set `GMAIL_PUSH_TOPIC=projects/PROJECT_ID/topics/gmail-push`, `GMAIL_PUSH_SUBSCRIPTION=projects/PROJECT_ID/subscriptions/gmail-push-app` and `GMAIL_PUSH_CREDENTIALS=` the key file's absolute path, then run `php artisan config:clear`.
7. Start everything with `composer dev` (server, queue, scheduler, push listener, Vite). The listener registers each syncing account with Gmail (`users.watch`) and `app:gmail-watch` renews registrations hourly, a day before Gmail's 7-day expiry.

Push only works while `EMAIL_BACKGROUND_SYNC_ENABLED=true`; with it off, or with any setting missing, the listener waits idle and nothing is registered. Accounts whose sync is paused, failing with backoff, or needing reconnection are not synced early.

Daily cache pruning is a local data-retention operation, separate from Gmail synchronization. Review defaults before scheduling it: metadata/pages are generally retained 30 days, bodies 7 days; abandoned uploads use TTL cleanup. Never experiment on data you need to preserve.

## Before public hosting

Review [limitations](LIMITATIONS.md) and [security policy](../SECURITY.md): HTTPS, production environment/debug values, secure/encrypted sessions, proxy/web-root restrictions, protected database administration, key/database recovery, mail delivery, log rotation, privacy/removal policies and Google production requirements. The example environment is a local development template, not a production configuration.
