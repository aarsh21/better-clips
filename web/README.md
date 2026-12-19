# Better Clips dashboard

Open `/apps/?edit=new` to try a sample or select one MP4. No folder access or sign-in is required. Quick edit supports trim, vertical crop, volume and text. **Open full FilmCraft** launches the self-hosted [FilmCraft](https://github.com/storytold/filmcraft) timeline. Drafts stay in this browser. Clearing site data removes drafts and pending browser saves.

Sign in at `/apps/` with the Google account you paired in OBS. The plugin keeps a local MP4. The Worker forwards each 8 MiB part to a resumable YouTube upload and requests unlisted visibility. Anyone with the link can watch an unlisted video. Google can restrict uploads to private. D1 holds identities, device token hashes, encrypted upload credentials, checkpoints and clip metadata. The library lists completed uploads from their receipts, without syncing your channel. Renaming or removing an original here leaves YouTube unchanged. Check YouTube Studio for current visibility.

**Export MP4** renders on your device. Choose **Save to device and library** to download the MP4 and save that same edit in private R2 (512 MiB per edit, 5 GiB per account). A retry resumes the library save without repeating the download. Guests and unchanged previews can download only. Better Clips never posts edits to YouTube.

## Local development

From `web/`, run `pnpm install`. Copy `.dev.vars.example` to `.dev.vars` for sign-in. Set `CREDS_KEY` to 32 random bytes in base64, plus `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for a Google Web OAuth client. Register the exact development origin followed by `/api/youtube/callback`. Never commit the secrets. Leave `GOOGLE_OAUTH` unset outside isolated tests.

Run `pnpm exec wrangler d1 migrations apply clips-app --local -c wrangler.app.jsonc`, then `pnpm dev`. The first build downloads and verifies the pinned FilmCraft bundle with Python 3. `pnpm check` runs TypeScript and lint checks. `pnpm build` builds the Worker and React app.

## Moving from the old YouTube plugin

1. Use your own account and D1 IDs in `wrangler.app.jsonc`. Bind `DB` and the private `EDITS` R2 bucket (`better-clips-private` by default). Disable public access and browser CORS. Abort incomplete multipart uploads after one day. Do **not** expire completed `edits/` objects. The scheduled Worker cleans up stale reservations and retries deletions every 15 minutes.
2. Configure the same three Worker secrets as in development. Keep the existing Google Web client callback at `/api/youtube/callback`. Browser sign-in uses `openid email`. Only OBS pairing adds `youtube.upload` and offline access. Confirm OAuth verification, quota and [eligibility for unlisted uploads](https://developers.google.com/youtube/v3/docs/videos/insert). Do not log OAuth query strings, headers or secrets.
3. With `CLOUDFLARE_API_TOKEN` in the environment, run `pnpm preflight` from `web/`. It reads Worker secret names, R2 access and lifecycle rules, and D1 migration history. Expect the D1 check to block until the upgrade. Resolve other failures before downtime. This check cannot validate secret values or Google approval.
4. Stop new uploads, let pending uploads finish, pause the old Worker and scheduled jobs, and back up D1. Apply migrations through `0017_private_library.sql`. If `drain_youtube_uploads_first` fails, let the old Worker finish or expire pending uploads (seven days). The migration keeps user identities and watch links, drops expired uploads, YouTube credentials and device pairings, and leaves videos on YouTube. Rolling back requires restoring the backup and old Worker together. Users can revoke prior grants in [Google Account](https://myaccount.google.com/permissions).
5. Publish compatible OBS packages before building the site with `VITE_PLUGIN_RELEASE=0.7.0 pnpm build`. Otherwise use `pnpm build` to offer the browser editor without incompatible installers. `pnpm run deploy` repeats the production checks before publishing. Re-pair each OBS device. Verify capture, playback, editing, private save and deletion with a test account before reopening traffic.

## Optional YouTube import

Leave both importer settings unset by default. [YouTube’s developer policies](https://developers.google.com/youtube/terms/developer-policies) prohibit scraping and require prior written approval for downloads. Video ownership alone does not authorize this service. Without approval covering this method, choose a single MP4 from your device or download your upload through YouTube Studio.

For an approved service, follow the [importer contract](importer/README.md). **Edit in FilmCraft** opens an eligible OBS replay without a folder picker. The Worker passes the video and channel IDs from the upload receipt to the private importer. It checks both before streaming a temporary copy to the browser. This requires a public or unlisted video marked as not made for kids. If the importer is unavailable or YouTube is still processing the replay, retry later or choose one MP4.

For other videos at `/apps/?edit=youtube`, the user confirms permission and audience, then adds a one-hour code on its own line in the YouTube description. This proves control only. The Worker sends the video ID and code instead of a channel ID. Neither path shares cookies or Google tokens with the importer.

Build with `docker build -t better-clips-importer importer`. Use a private HTTPS gateway, block outbound access to private networks and instance metadata, cap resources, provide isolated temporary storage (at least 1 GiB plus overhead), and keep the rest read-only. Disable caching and buffering, preserve `Content-Length` and allow at least 80 seconds per job. Each instance accepts one job at a time. Accounts can attempt 12 imports per ten minutes.

Set `YOUTUBE_IMPORT_SECRET` on the importer. After verifying `/ready`, set both Worker secrets: the same `YOUTUBE_IMPORT_SECRET` and `YOUTUBE_IMPORT_ORIGIN` (exact HTTPS origin without a trailing slash). Supply both in the deployment environment as well so the preflight can call `/ready` without sending a video. It checks that gateway and credential pair, not the hidden values on the Worker.

## Local verification

See [the web workflow](../.github/workflows/web.yaml) for the disposable Wrangler setup, dependencies and test commands. `worker/tests/filmcraft_local.py` requires a fresh local database, a local bucket and free fixture ports 9393 and 9394. It uses a local identity provider and media, checks the uploaded bytes, renders both editors, tests a lost response and blocks external browser requests. Run it again with `CLIPS_UPLOAD_PROBE` set to the compiled C++ probe to exercise OBS’s actual HTTP transport. Never point the fixtures at production.
