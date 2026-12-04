# Contributing

Start with [installation](docs/INSTALLATION.md) and a small issue describing the problem/proposal. Keep changes focused, follow Laravel/React conventions and discuss new dependencies/provider integrations before implementation.

## Development

Use your own empty database, `.env` and OAuth project. Keep background sync disabled unless intentionally opting into live operation. Never use a maintainer's credentials or mailbox.

Run the checks in the README before a pull request. Backend tests use `:memory:` SQLite; MariaDB tests require a separate empty `*_testing` database. Never remove database guards, reset an existing installation or use real Gmail in automated tests. Use `Http::fake()`/`Http::preventStrayRequests()` and synthetic frontend responses. Browser helpers require testing databases and block provider traffic.

Preserve owner/account isolation, encryption, explicit write permissions and bounded pagination. Do not add public registration, permanent Gmail deletion, automatic send retries or extra OAuth scopes without a reviewed design. Email, attachments and provider responses are untrusted data.

## Pull requests and reports

Describe behavior, rationale, tests and limitations. Screenshots must use clearly synthetic fixtures, with no real mailbox content, addresses, identifiers or developer-console secrets. Never attach `.env`, cookies, request headers, logs, databases, private attachments or exports. Preserve the existing visual language and responsive behavior.

Use issue templates for non-sensitive bugs/features. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Run `python scripts/release-audit.py` before release preparation; it prints paths/counts rather than detected secret values. Never force-add ignored files. Heuristic scanning is not a guarantee.

By contributing, you agree that your original contributions may be distributed under the MIT license. Retain third-party notices and identify externally sourced material and its license.
