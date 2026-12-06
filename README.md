# Email Dashboard

**v0.1.0 Public Beta — self-hosted, Gmail-first.**

Manage multiple Gmail and Google Workspace mailboxes from one application login. Email Dashboard combines a unified inbox, cross-account search and an encrypted local cache with a responsive React interface.

This is beta software for developers evaluating their own installation, not a hosted email service or a production security certification. Each installation needs its own Google OAuth application and credentials.

## Features

- Unified and individual inboxes, chronological merging and independent pagination. Every connected account is included automatically.
- Persistent cache-first loading, incremental Gmail History synchronization and unread counts.
- Sanitized HTML reading in a scriptless sandbox; remote images blocked by default.
- Compose, replies, forwarding, attachments, drafts and mailbox actions, subject to granted permissions. Opening an unread conversation marks it read in Gmail.
- Account names, colors, icons, ordering, defaults and connection diagnostics.
- Light/dark themes, timezone/privacy preferences, mobile navigation and a collapsible account rail.
- Invitation-only application users and owner-scoped mailbox access. Google connects mailboxes; it does not sign users into the application.
- Optional synchronization jobs and deduplicated local notifications. **Automatic synchronization defaults off.**
- Optional near real-time mail through Gmail push (Google Cloud Pub/Sub): new mail appears within seconds, with scheduled sync as the fallback. No extra Gmail permission.

Outlook, Yahoo, IMAP and App Password integrations are not implemented. No AI processing of email content is included.

## Screenshots

Demo mode with synthetic accounts and messages (`EMAIL_DEMO_MODE=true`); no real mailbox is shown.

![Unified inbox across several accounts](docs/images/unified-inbox.png)

| Reading a conversation | Composing |
|---|---|
| ![Reading a conversation](docs/images/reading.png) | ![Composing a message](docs/images/compose.png) |

<img src="docs/images/mobile.png" alt="Inbox on a phone" width="260">

## Stack

Laravel 12 · Inertia 2 · React 19 · TypeScript · Tailwind CSS 4 · Vite 6 · MariaDB · PHPUnit · Vitest.

## Get started

Requirements: **PHP 8.4.1+ for the committed dependency lockfile**, Laravel's required extensions and PDO MySQL/SQLite, Composer 2, Node.js 22+ with npm, and MariaDB 10.11+. SQLite is used for isolated tests. Laravel's framework minimum is lower, but selected locked Symfony packages require PHP 8.4.1+. Check with `composer check-platform-reqs`.

Use a **new directory and empty database you own**. These commands are not an upgrade/recovery procedure for an existing installation.

```sh
git clone https://github.com/Prince-sobrevilla/email-dashboard.git
cd email-dashboard
composer install
npm ci
cp .env.example .env
php artisan key:generate
```

On PowerShell, use `Copy-Item .env.example .env` instead of `cp`. Copy only when `.env` does not exist. Configure your own database credentials, then:

```sh
php artisan migrate
php artisan app:create-owner
npm run build
composer dev:web
```

The owner command prompts for a name, address and password; no default application login is shipped. Open `http://127.0.0.1:8000`. Do not use `--seed` for a real installation: the default seeder is a development fixture.

Keep `EMAIL_BACKGROUND_SYNC_ENABLED=false` while evaluating. `composer dev:web` starts only the web server and Vite, so mail loads when you open a folder or refresh.

### Automatic and real-time mail (optional)

1. Set `EMAIL_BACKGROUND_SYNC_ENABLED=true` and run `php artisan config:clear`.
2. Start with `composer dev`: web server, queue worker, scheduler, Gmail push listener and Vite. Keep it running; automatic sync stops when it stops.

Without push settings, accounts sync on the interval chosen in Settings (30 s to 15 min). For mail within seconds, also set `GMAIL_PUSH_TOPIC`, `GMAIL_PUSH_SUBSCRIPTION` and `GMAIL_PUSH_CREDENTIALS` after creating a Pub/Sub topic, pull subscription and service-account key: step-by-step in [configuration](docs/CONFIGURATION.md#gmail-push-optional-near-real-time). Keep the key file outside the repository or in `storage/app/private/`, never in Git.

Follow [installation](docs/INSTALLATION.md) and [configuration](docs/CONFIGURATION.md) for database/OAuth setup. For a local UI preview without Google, set `EMAIL_DEMO_MODE=true` in your own environment; fixtures are synthetic and demo mode must remain off in production.

## Your Google OAuth application

Enable the Gmail API, configure consent/test users and create a **Web application** OAuth client. The default local redirect URI is:

```text
http://127.0.0.1:8000/oauth/google/callback
```

Put your own `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` in `.env`, never source, issues or screenshots. Sign into the dashboard with your application login before connecting a mailbox.

Requested scopes: `openid`, `email`, `profile` and `gmail.modify`. The Gmail scope is restricted: public use may require Google verification/security assessment, depending on applicable exceptions and data handling. Publishing source does not verify your OAuth application. Read [Google's scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) and [restricted-scope requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

## Development checks

```sh
php artisan test
npm run test
npm run types
npx eslint .
npm run format:check
php vendor/bin/pint --test
npm run build
python scripts/release-audit.py
```

Build assets before backend tests on a fresh clone; do not build concurrently with backend tests. Tests use isolated databases, synthetic responses and HTTP fakes. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Beta limitations and security

Read [limitations](docs/LIMITATIONS.md), [security policy](SECURITY.md), [release notes](docs/releases/v0.1.0.md) and the [changelog](CHANGELOG.md) for changes since v0.1.0. Production needs HTTPS, debug disabled, secure/encrypted sessions, least-privilege database access, protected key/database backups, log retention and supervised workers. Windows timeouts, actual live notifications and production multi-worker operation have verification limits.

OAuth credentials and cached mail are encrypted using your application key. Loss of the key makes them unreadable; possession of both key and database permits decryption. Back up the key separately. Never share databases, keys, mailbox exports or private screenshots.

## Contributing and license

Read [CONTRIBUTING.md](CONTRIBUTING.md); use synthetic reproduction data and report vulnerabilities privately through the process in [SECURITY.md](SECURITY.md).

Original contributions are [MIT-licensed](LICENSE); third parties retain their own licenses ([notices](THIRD_PARTY_NOTICES.md)). No Google or Laravel endorsement is implied.
