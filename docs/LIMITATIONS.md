# Public beta limitations

v0.1.0 is an evaluation release, not a production-readiness or penetration-test certification.

- Gmail/Google Workspace only. No Outlook, Yahoo, IMAP, App Password or Google app-login integration.
- OAuth is configured by each operator. Testing audience/token behavior, Workspace policies and restricted-scope verification can affect connectivity. No Google approval is bundled.
- Automatic sync defaults disabled. Explicit browsing can still retrieve data. Do not start workers/schedulers as an incidental installation step.
- Cache-first views are previews of bounded persisted pages, not an offline copy of a whole mailbox. Cold/stale views depend on Gmail latency/quota. Gmail does not provide an immutable transactional pagination snapshot; concurrent mailbox changes can alter traversal membership.
- Sending, writes and drafts depend on account scopes. Ambiguous sends are not automatically retried. Some mailbox actions have only mocked coverage; do not interpret UI availability as comprehensive live verification.
- Actual new-arrival OS notification delivery, production multi-worker throughput and forced live crash recovery remain unverified. Browser alert claims are best-effort without Web Locks/persistent storage.
- Windows lacks pcntl timeout enforcement. A hung worker can outlive assumed recovery deadlines; production needs supervision and enforceable process lifetime limits.
- Default development debug, cookies, database administration and log-mail settings are unsuitable for public hosting. Harden them, backups, key restoration, private storage and log retention before exposure.
- Full application script-src nonce CSP and complete accessibility certification are not provided. Some light-warning/dark-button text contrast falls below normal-text guidance; keyboard/responsive tests are not full screen-reader/WCAG certification.
- Recovery drafts use per-tab sessionStorage and may remain after logout; ownership is checked before restoration. Establish a shared-device policy. Private abandoned uploads and backups/logs can outlive immediate account removal until retention cleanup.
- Google account photos are optional; email remote images default blocked. Bunny Fonts are requested externally. Review third-party asset privacy or self-host licensed fonts for a stricter deployment.
- Disconnect/removal does not revoke the shared Google grant; users can revoke access through their Google Account settings.

Public bug reports must use synthetic data. Never attach private mail, real account screenshots, databases, credentials or raw operational logs. See [SECURITY.md](../SECURITY.md).
