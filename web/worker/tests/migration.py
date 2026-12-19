"""Exercise the upgrade with real legacy rows, not just an empty D1 database."""

import sqlite3
import unittest
from pathlib import Path


class PrivateLibraryMigration(unittest.TestCase):
    def test_upgrade(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("PRAGMA foreign_keys=ON")
        migration = Path(__file__).resolve().parents[2] / "migrations/0017_private_library.sql"
        for path in sorted(migration.parent.glob("*.sql")):
            if path >= migration:
                break
            db.executescript(path.read_text())
        db.executescript("""
            INSERT INTO users VALUES ('a','a@example.org',1),('b','b@example.org',2);
            INSERT INTO youtube_accounts(user_id,subject,channel_id,channel_title,refresh_enc,key_version,scopes,had_clips)
              VALUES ('a','sub1','chan1','A','old',1,'old',0),('b','sub2','chan2','B','old',1,'old',1);
            INSERT INTO youtube_codes(hash,user_id,expires) VALUES ('code','a',123);
            INSERT INTO youtube_devices VALUES ('device','b','hash',123);
            INSERT INTO youtube_clips(id,user_id,videoId,size,title,description,privacy,category,recordedAt,uploaded,madeForKids)
              VALUES ('one','a','video1',55,'One','','unlisted','','date','date',NULL),
                     ('two','b','video2',99,'Two','','private','','date','date',1),
                     ('pending','a',NULL,34,'Three','','private','','date',datetime('now'),0);
        """)
        upgrade = "BEGIN;\n" + migration.read_text() + "\nCOMMIT;"
        with self.assertRaisesRegex(sqlite3.IntegrityError, "drain_youtube_uploads_first"):
            db.executescript(upgrade)
        db.rollback()
        self.assertEqual(db.execute("SELECT count(*) FROM youtube_clips").fetchone(), (3,))
        db.execute("UPDATE youtube_clips SET uploaded=datetime('now','-8 days') WHERE id='pending'")
        db.executescript(upgrade)
        self.assertEqual(db.execute("SELECT id,subject,had_clips FROM users ORDER BY id").fetchall(),
                         [('a', 'sub1', 0), ('b', 'sub2', 1)])
        self.assertEqual(db.execute("SELECT id,user_id,videoId,channelId,privacy,madeForKids,size FROM clips ORDER BY id").fetchall(),
                         [('one', 'a', 'video1', 'chan1', 'unlisted', None, 0),
                          ('two', 'b', 'video2', 'chan2', 'private', 1, 0)])
        for table in ('devices', 'pairing_codes', 'obs_uploads'):
            self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone(), (0,))
        self.assertFalse(db.execute("SELECT name FROM sqlite_schema WHERE name LIKE 'youtube_%'").fetchall())
        self.assertFalse(db.execute("PRAGMA foreign_key_check").fetchall())


if __name__ == '__main__':
    unittest.main()
