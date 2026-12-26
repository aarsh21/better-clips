-- Cleanup retries up to 20 marked clips every 15 minutes.
CREATE INDEX clips_deleting ON clips(deleting) WHERE deleting=1;
