# Changelog

## Unreleased

### Fixed
- Opening an unread conversation now marks it read in Gmail (through the existing mark-as-read action), so it stays read after going back or refreshing. Cached pages and unread counts update with it. Read-only accounts and already-read mail send no change; a refused change restores the unread state and shows an error. Manual "Mark as unread" is unchanged.

## v0.1.0 — Public Beta (prepared; not published)

Initial source release candidate: multi-account Gmail dashboard, unified inbox/search, encrypted persistent cache, incremental History sync, compose/drafts/actions, invitation-only users, settings and a persistent collapsible account rail.

Includes install/configuration guides, contribution/security policies, issue templates, MIT licensing and release exclusions. Automatic sync defaults off. No hosted service, additional provider, production certification or delivery guarantee is included.

See [release notes](docs/releases/v0.1.0.md). The Git tag and GitHub pre-release require maintainer approval; this file does not indicate either exists.
