# Changelog

## Unreleased

### Added
- Optional Gmail push (Google Cloud Pub/Sub, pull subscription): new mail syncs within seconds instead of at the next scheduled check. `php artisan app:gmail-push` listens (idle when unconfigured), `app:gmail-watch` renews Gmail watches hourly, and push-triggered syncs use their own queue worked first. No extra Gmail scope; setup in docs/CONFIGURATION.md.

### Changed
- Open tabs check the local status every 3 s while visible (database only). With push configured, scheduled checks become a fallback at most every 10 minutes.
- `composer dev` adds the push listener and runs a persistent `queue:work --queue=push,default` worker.

### Fixed
- Accounts registered for Gmail push show "Up to date" between fallback checks instead of falling back to "Connected" after two minutes.
- Newly added accounts are always included in the inbox: the account filter chip and the routine "N of N accounts" line are hidden and the selection is no longer saved (failures with Retry still show).
- An open tab no longer reloads every account when background sync is switched back on; only accounts that changed meanwhile.
- Opening an unread conversation now marks it read in Gmail (through the existing mark-as-read action), so it stays read after going back or refreshing. Cached pages and unread counts update with it. Read-only accounts and already-read mail send no change; a refused change restores the unread state and shows an error. Manual "Mark as unread" is unchanged.

## v0.1.0 — Public Beta (prepared; not published)

Initial source release candidate: multi-account Gmail dashboard, unified inbox/search, encrypted persistent cache, incremental History sync, compose/drafts/actions, invitation-only users, settings and a persistent collapsible account rail.

Includes install/configuration guides, contribution/security policies, issue templates, MIT licensing and release exclusions. Automatic sync defaults off. No hosted service, additional provider, production certification or delivery guarantee is included.

See [release notes](docs/releases/v0.1.0.md). The Git tag and GitHub pre-release require maintainer approval; this file does not indicate either exists.
