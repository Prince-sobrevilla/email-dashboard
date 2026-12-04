# Security policy

v0.1.0 is a public beta for self-hosted evaluation, not a production security certification. Fixes target the latest beta; no long-term support or response-time commitment is made. Read [limitations](docs/LIMITATIONS.md).

## Report privately

Use GitHub **Security → Report a vulnerability** if enabled for this repository. Do not post public exploit details. If private reporting is unavailable, open an issue containing only a request for a private reporting channel, without technical details, and wait for a maintainer-provided channel.

Provide an affected version, impact and minimal synthetic reproduction. Never submit real credentials, tokens, session cookies, private mail, attachments or databases. No bounty program is offered.

## Safe operation

- Supply your own OAuth credentials; never commit `.env` or share the application key.
- Keep background sync off during setup. The switch gates automatic work, not deliberate mailbox browsing/manual requests.
- Before exposure: HTTPS, `APP_ENV=production`, `APP_DEBUG=false`, secure/encrypted sessions, least-privilege DB accounts and only `public/` as web root.
- Restrict storage/log access and retention. The development log mailer can contain reset links; configure operational mail delivery separately.
- Protect encrypted backups and a separate key backup; test restoration in isolation. Never experiment with key rotation on existing data.
- Review dependencies and Google's verification/privacy obligations for your deployment. An open-source release is not OAuth approval.

Maintainer operational records, runtime data, screenshots and secrets are excluded from releases. Report accidental disclosure privately without reproducing its contents in a public issue.
