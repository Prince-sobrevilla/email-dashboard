# Email Dashboard

**v0.1.0 Public Beta — self-hosted, Gmail-first.**

Manage multiple Gmail and Google Workspace mailboxes from one application login. Email Dashboard combines a unified inbox, cross-account search and an encrypted local cache with a responsive React interface.

This is beta software for developers evaluating their own installation, not a hosted email service or a production security certification. Each installation needs its own Google OAuth application and credentials.

## Features

- Unified and individual inboxes, account filters, chronological merging and independent pagination.
- Persistent cache-first loading, incremental Gmail History synchronization and unread counts.
- Sanitized HTML reading in a scriptless sandbox; remote images blocked by default.
- Compose, replies, forwarding, attachments, drafts and mailbox actions, subject to granted permissions.
- Account names, colors, icons, ordering, defaults and connection diagnostics.
- Light/dark themes, timezone/privacy preferences, mobile navigation and a collapsible account rail.
- Invitation-only application users and owner-scoped mailbox access. Google connects mailboxes; it does not sign users into the application.
- Optional synchronization jobs and deduplicated local notifications. **Automatic synchronization defaults off.**

Outlook, Yahoo, IMAP and App Password integrations are not implemented. No AI processing of email content is included.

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

Keep `EMAIL_BACKGROUND_SYNC_ENABLED=false`. `composer dev:web` starts only the web server and Vite. `composer dev` also starts queue/scheduler processes and is not the default evaluation command.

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

Read [limitations](docs/LIMITATIONS.md), [security policy](SECURITY.md) and [release notes](docs/releases/v0.1.0.md). Production needs HTTPS, debug disabled, secure/encrypted sessions, least-privilege database access, protected key/database backups, log retention and supervised workers. Windows timeouts, actual live notifications and production multi-worker operation have verification limits.

OAuth credentials and cached mail are encrypted using your application key. Loss of the key makes them unreadable; possession of both key and database permits decryption. Back up the key separately. Never share databases, keys, mailbox exports or private screenshots.

## Contributing and license

Read [CONTRIBUTING.md](CONTRIBUTING.md); use synthetic reproduction data and report vulnerabilities privately through the process in [SECURITY.md](SECURITY.md).

Original contributions are [MIT-licensed](LICENSE); third parties retain their own licenses ([notices](THIRD_PARTY_NOTICES.md)). No Google or Laravel endorsement is implied.
