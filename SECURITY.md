# Security policy

## Reporting a vulnerability

Please don't open a public issue for security problems. Report them privately
through [GitHub's security advisories](https://github.com/aarsh21/better-clips/security/advisories/new),
or by email to aarshpersonal@proton.me.

Include what's affected (the plugin, the self-hosted app, the hosted app or the optional importer),
how to reproduce it, and what an attacker could do. You'll get a reply within a
few days, and credit in the fix's release notes if you'd like it.

Use disposable test clips and accounts. Redact Google and device tokens, cookies,
pairing codes, resumable upload URLs, unlisted video links and other private
data from logs and screenshots.

## Supported versions

Only the latest release of the plugin and the current `main` of the web app get
security fixes.

## What's in scope

- Google sign-in or OBS pairing connecting to the wrong account or exposing a device token or Google refresh token.
- Uploads without consent, uploads from an unpaired device, or use of the YouTube Data API for anything other than paired OBS uploads.
- Unauthorized access to private R2 edits, D1 records, upload sessions or unlisted links. Unlisted videos are viewable by anyone with the link.
- The optional importer using sign-in cookies or Google tokens, accepting private or made-for-kids videos, or skipping description proof for anything other than an eligible, authorized OBS upload.
- The install scripts running anything other than the official release.

Out of scope: attacks that require an already-leaked credential or encryption key, and denial of service through Cloudflare’s own limits.
