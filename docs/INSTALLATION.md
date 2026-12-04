# Installation

These instructions create a new local installation. Never overwrite another installation's `.env`, generate a replacement key for existing encrypted data, import someone else's database or reset an existing database.

## Requirements

- **PHP 8.4.1+ for this lockfile**, with [Laravel's required extensions](https://laravel.com/php/docs/12.x/deployment), PDO MySQL and PDO SQLite for tests. Laravel itself permits older PHP, but the selected locked Symfony packages require 8.4.1+. Check with `composer check-platform-reqs`; the local verified runtime is PHP 8.4.27.
- Composer 2; Node.js 22+ and npm; Git.
- MariaDB 10.11+ with a new empty application database and a dedicated account. Give it privileges on that database only, not global administration access. SQLite is the default test database; production SQLite operation has not been certified.
- A browser and, for real Gmail use, your own Google Cloud project/OAuth client.

## Install

```sh
git clone https://github.com/Prince-sobrevilla/email-dashboard.git
cd email-dashboard
composer install
npm ci
cp .env.example .env
php artisan key:generate
```

Use `Copy-Item .env.example .env` on PowerShell. Check that `.env` does not already exist before copying. Composer install scripts discover Laravel packages; they do not require your Google credentials.

Create an empty database using your database administration tool. Set `DB_CONNECTION=mariadb`, `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME` and `DB_PASSWORD` in your own `.env`. Use the same host as your database account's permitted host. Keep `EMAIL_BACKGROUND_SYNC_ENABLED=false` and `EMAIL_DEMO_MODE=false` for real-account evaluation.

```sh
php artisan migrate
php artisan app:create-owner
npm run build
composer dev:web
```

Visit `http://127.0.0.1:8000`. The owner creation command prompts for all identity/password information. Do not put a password on the command line. Additional application users join through owner-issued invitations; there is no public sign-up. The owner role does not grant access to another user's mail.

Configure [your OAuth client](CONFIGURATION.md) before connecting real mailboxes. For synthetic UI evaluation only, enable `EMAIL_DEMO_MODE=true` locally; keep it off when evaluating real accounts. Google is unnecessary for automated tests.

## Checks and development

Build assets once before backend tests, then run the README commands sequentially. `phpunit.xml` selects SQLite `:memory:` and the test guard rejects destructive non-testing databases. Never remove the guard. Browser acceptance uses headless Chrome, an isolated `*_testing` database, synthetic fixtures and blocked/faked provider HTTP; see the header of `tests/browser/ui-screenshots.mjs` for modes and required fixture variables. These helpers are not commands for a real database.

`composer dev:web` runs the web server and Vite only. To serve built assets without Vite, run `php artisan serve`. Do not use the full `composer dev` shortcut unless intentionally starting its worker and scheduler too.

## Updating later

Back up the database, private data and application key separately before an update. Review migrations/release notes, install locked dependencies, build assets and apply additive migrations during a controlled maintenance window. Never use `migrate:fresh`, `db:wipe` or a new `APP_KEY` as an update procedure. Existing encryption keys must remain available to decrypt tokens/cache.

## Troubleshooting

| Problem | Check |
|---|---|
| Database connection refused/denied | Database service, host/port and dedicated user grants; do not use an unrestricted administrator account. |
| Missing Vite manifest | Run `npm ci` and `npm run build`, or use the Vite development server. |
| Missing application key | Generate a key only for a new empty installation. Restore the original key for existing data. |
| Settings not taking effect | Run `php artisan config:clear` after editing your own environment; restart any long-lived processes. |
| Reset email not delivered | The default log mailer does not deliver email. Configure your own mail service; protect logs containing reset links. |
| Windows process/timeouts | Use `composer dev:web`; production sync workers need enforceable deadlines and supervision. |
