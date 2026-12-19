-- Stop the old Worker before cutover. Preserve identity and watch links, not
-- channel grants, upload sessions or devices paired to a different destination.
-- Match the old Worker's seven-day expiry. Fail before changing the schema
-- rather than silently losing a replay that can still finish uploading.
CREATE TABLE cutover_guard (pending INTEGER CONSTRAINT drain_youtube_uploads_first CHECK (pending=0));
INSERT INTO cutover_guard SELECT count(*) FROM youtube_clips
  WHERE videoId IS NULL AND coalesce(unixepoch(uploaded),unixepoch()) >= unixepoch('now','-7 days');
DROP TABLE cutover_guard;

ALTER TABLE users ADD COLUMN subject TEXT;
CREATE UNIQUE INDEX users_by_subject ON users(subject);
UPDATE users SET subject=(SELECT subject FROM youtube_accounts WHERE user_id=users.id);
ALTER TABLE users ADD COLUMN import_window INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN import_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN had_clips INTEGER NOT NULL DEFAULT 0;
UPDATE users SET had_clips=1 WHERE id IN (SELECT user_id FROM youtube_accounts WHERE had_clips=1);

CREATE TABLE pairing_codes (
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL, challenge TEXT NOT NULL, refresh_enc TEXT NOT NULL
);
CREATE TABLE devices (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, last_seen INTEGER NOT NULL, refresh_enc TEXT NOT NULL
);
CREATE INDEX devices_owner ON devices(user_id);

-- Only the Worker sees Google's resumable URL. Unpairing drops pending sessions.
CREATE TABLE obs_uploads (
  id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL,
  recordedAt TEXT NOT NULL, madeForKids INTEGER NOT NULL, size INTEGER NOT NULL,
  session_enc TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX obs_upload_device ON obs_uploads(device);

CREATE TABLE clips (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL,
  recordedAt TEXT NOT NULL, uploaded TEXT NOT NULL, durationSeconds REAL,
  videoId TEXT, channelId TEXT, privacy TEXT, madeForKids INTEGER,
  size INTEGER NOT NULL, job TEXT, device TEXT,
  upload_id TEXT, parts TEXT NOT NULL DEFAULT '[]', expires INTEGER,
  deleting INTEGER NOT NULL DEFAULT 0, UNIQUE(user_id,job), UNIQUE(user_id,videoId),
  CHECK ((videoId IS NOT NULL AND size=0 AND job IS NULL AND upload_id IS NULL)
      OR (videoId IS NULL AND job IS NOT NULL AND size>0 AND device IS NULL))
);
CREATE INDEX clips_expiry ON clips(expires) WHERE expires IS NOT NULL;
CREATE INDEX clips_owner_date ON clips(user_id,recordedAt DESC);
INSERT INTO clips(id,user_id,title,description,category,recordedAt,uploaded,durationSeconds,videoId,channelId,privacy,madeForKids,size)
  SELECT c.id,c.user_id,c.title,c.description,c.category,c.recordedAt,c.uploaded,c.durationSeconds,c.videoId,a.channel_id,c.privacy,c.madeForKids,0
  FROM youtube_clips c JOIN youtube_accounts a ON c.user_id=a.user_id WHERE c.videoId IS NOT NULL;
CREATE TRIGGER library_history AFTER DELETE ON clips WHEN OLD.upload_id IS NULL BEGIN
  UPDATE users SET had_clips=1 WHERE id=OLD.user_id;
END;

CREATE TABLE imports (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  videoId TEXT NOT NULL, proof TEXT NOT NULL, expires INTEGER NOT NULL,
  UNIQUE(user_id,videoId)
);
DROP TABLE youtube_codes;
DROP TABLE youtube_devices;
DROP TABLE youtube_clips;
DROP TABLE youtube_accounts;
