# Optional YouTube importer

Keep this Linux service private to the Worker. Set `YOUTUBE_IMPORT_SECRET` to a
shared random token of at least 32 printable, non-space ASCII characters. The
bearer token authenticates the Worker **only**. The importer uses yt-dlp without
YouTube sign-in, supplied cookies or a Google API key. Never forward browser
headers or mount a browser profile.

## Before enabling the Worker

Through the private HTTPS gateway, send `GET /ready` with only the usual
`Authorization: Bearer <YOUTUBE_IMPORT_SECRET>` and no body. Require `204`
before setting the Worker's importer origin. The check loads yt-dlp and its
bundled EJS files, checks Node support, and encodes and probes a tiny H.264/AAC
MP4 in temporary storage. It does not contact YouTube or reserve an import slot.
`401` means authentication failed, `503` means the runtime check failed and
`504` means it exceeded five seconds. No response includes diagnostics.

## Worker contract

Ask the user to confirm they have permission to import the video and that it
is not made for kids. The importer does not verify permission or audience.
Send `POST /import` with `Authorization: Bearer <YOUTUBE_IMPORT_SECRET>`,
`Content-Type: application/json`, a `Content-Length` of at most 128 bytes and
exactly one of the two request shapes below.

### Manual import

Generate 16 random bytes per account and video. Store the expected challenge
for that pair: `better-clips:` followed by 32 lowercase hexadecimal digits.
Ask the user to put it on its own line in the video description, without
spaces or other text. The challenge is public: use the Worker’s stored value,
never a value chosen by the caller or copied from a description.

```json
{"videoId":"AbCd_123-45","proof":"better-clips:0123456789abcdef0123456789abcdef"}
```

### Server-confirmed OBS upload

Use this mode only when the Worker has a Google upload receipt for this
account’s OBS upload. Read both IDs from the stored receipt, never from user
input. The importer trusts the Worker to check the receipt and account. It
requires yt-dlp’s video and channel IDs to match exactly, without checking for
a description code. Do not send the receipt itself or any Google credentials.

```json
{"videoId":"AbCd_123-45","channelId":"UCaaaaaaaaaaaaaaaaaaaaaa"}
```

### Checks and responses

In both modes the service checks the video ID, channel ID format, public or
unlisted visibility and the mode-specific requirement before processing or
downloading media. Inaccessible,
age-restricted, live or upcoming videos and DRM-protected media are ineligible.
Success returns `200 video/mp4`. Errors have empty bodies: `422` for missing
or mismatched proof, a receipt ID mismatch or unavailable media, `400` for malformed
input including mixed modes, extra or duplicate fields or cookies,
`401` for invalid service credentials, `413` for the 512 MiB limit, `429` when
busy, `502` for a service failure and `504` for a timeout.

## Offline tests

Install `'yt-dlp[default]==2026.12.12'` (plain `yt-dlp` omits EJS).
With Node 22+, FFmpeg and ffprobe on `PATH`, run
`python -B -m unittest web.importer.test_importer` from the repository root.
The tests use mocked metadata and locally generated media, not live YouTube.
