"""Offline contract tests. Run with python -B -m unittest web.importer.test_importer."""

from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

if __package__:
    from . import download, server
else:
    import download
    import server

SECRET = "local-only-" * 4
VIDEO = "AbCd_123-45"
CHANNEL = "UC" + "a" * 22
PROOF = "better-clips:" + "0123456789abcdef" * 2
SOURCE = dict(videoId=VIDEO, proof=PROOF)
BODY = json.dumps(SOURCE)
OBS_BODY = json.dumps(dict(videoId=VIDEO, channelId=CHANNEL))


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-count_frames", "-show_entries",
        "stream=codec_type,codec_name,nb_read_frames", "-of", "json", path,
    ]))["streams"]


def fixture(ydl, video_id, proof_or_channel):
    # This file is not included in the image. Substitute only the extractor;
    # yt-dlp still selects and downloads the tracks before our real FFmpeg run.
    ydl.params["enable_file_urls"] = True
    formats = []
    for path in sys.argv[5:]:
        codecs = {s["codec_type"]: s["codec_name"] for s in probe(path)}
        formats.append(dict(
            url=Path(path).as_uri(), ext=Path(path).suffix[1:],
            vcodec=codecs.get("video", "none"), acodec=codecs.get("audio", "none"),
        ))
    return dict(id=video_id, title="Practice lap", formats=formats, extractor="youtube")


@contextmanager
def fixture_server(source, secret, address=("127.0.0.1", 0), *, audio=None):
    """Start the real HTTP service on loopback with one locally owned fixture."""
    paths = [Path(source).resolve()]
    if audio:
        paths.append(Path(audio).resolve())
    with server.Importer(address, secret) as app:
        app.command = lambda video_id, proof_or_channel: [
            sys.executable, "-B", __file__, "fixture", video_id, proof_or_channel, str(download.MAX_BYTES), *paths
        ]
        thread = threading.Thread(target=app.serve_forever, args=(0.05,))
        thread.start()
        try:
            yield app
        finally:
            app.shutdown()
            thread.join()


def request(app, body=BODY, secret=SECRET, path="/import", method="POST", **headers):
    conn = http.client.HTTPConnection(*app.server_address, timeout=10)
    if secret is not None:
        headers["Authorization"] = f"Bearer {secret}"
    conn.request(method, path, body, {"Content-Type": "application/json", **headers})
    return conn


class ImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        cls.source = folder / "Practice lap.mp4"
        cls.video = folder / "video.webm"
        cls.audio = folder / "audio.webm"
        subprocess.run([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=24:d=1",
            "-f", "lavfi", "-i", "sine=frequency=660:duration=1",
            "-c:v", "libx264", "-c:a", "aac", cls.source,
            "-an", "-c:v", "libvpx-vp9", cls.video,
            "-vn", "-c:a", "libopus", cls.audio,
        ], check=True)

    def response(self, app, status, **kwargs):
        conn = request(app, **kwargs)
        with conn.getresponse() as result:
            data = result.read()
            self.assertEqual(result.status, status)
            if status == 204:
                self.assertNotIn("Content-Length", result.headers)
            else:
                self.assertEqual(int(result.headers["Content-Length"]), len(data))
            self.assertEqual(result.headers["Cache-Control"], "no-store")
            if status == 200:
                self.assertEqual(result.headers["Content-Type"], "video/mp4")
            else:
                self.assertEqual(data, b"")
        conn.close()
        return data

    def test_ready(self):
        with fixture_server(self.source, SECRET) as app:
            ready = dict(method="GET", path="/ready", body=None)
            with patch.object(server.Handler, "run_child") as child:
                self.response(app, 401, **ready, secret=None)
                self.response(app, 401, **ready, secret="wrong")
                self.response(app, 401, **ready, authorization=f"Bearer {SECRET}")
                self.response(app, 400, **ready, Cookie="session=example")
                self.response(app, 400, method="GET", path="/import", body=None)
                self.response(app, 400, path="/ready")
                child.assert_not_called()
            with app.busy:
                self.response(app, 204, **ready)

    def test_ready_missing_dependencies(self):
        tools = {name: shutil.which(name) for name in ("node", "ffmpeg", "ffprobe")}
        with fixture_server(self.source, SECRET) as app:
            for missing in tools:
                with self.subTest(missing=missing), tempfile.TemporaryDirectory() as folder:
                    for name, path in tools.items():
                        if name != missing:
                            (Path(folder) / name).symlink_to(path)
                    with patch.dict(os.environ, PATH=folder):
                        self.response(app, 503, method="GET", path="/ready", body=None)
            with patch.object(tempfile, "TemporaryDirectory", side_effect=PermissionError):
                self.response(app, 503, method="GET", path="/ready", body=None)

    def test_mp4_split_tracks_and_silent_video(self):
        for source, audio, expected in [
            (self.source, None, ["h264", "aac"]),
            (self.video, self.audio, ["h264", "aac"]),
            (self.video, None, ["h264"]),
        ]:
            with self.subTest(source=source, audio=audio), fixture_server(source, SECRET, audio=audio) as app:
                output = self.source.with_name("output.mp4")
                output.write_bytes(self.response(app, 200))
                streams = probe(output)
                self.assertEqual([s["codec_name"] for s in streams], expected)
                self.assertEqual(streams[0]["nb_read_frames"], "24")

    def test_confirmed_upload_request(self):
        with fixture_server(self.source, SECRET) as app:
            app.command = Mock(wraps=app.command)
            self.response(app, 401, body=OBS_BODY, secret="other")
            self.response(app, 400, body=OBS_BODY, Cookie="session=example")
            self.response(app, 200, body=OBS_BODY)
            app.command.assert_called_once_with(VIDEO, CHANNEL)

    def test_request_contract(self):
        with self.assertRaises(ValueError):
            server.Importer(("127.0.0.1", 0), "x" * 31)
        with fixture_server(self.source, SECRET) as app:
            app.command = Mock()
            self.response(app, 401, secret="other")
            self.response(app, 400, path="/import?videoId=" + VIDEO)
            self.response(app, 400, Cookie="session=example")
            self.response(app, 422, body=json.dumps({"videoId": VIDEO}))
            for body in [
                "{", "[]", " " * 200, json.dumps(SOURCE | {"url": "file:///tmp"}),
                '{"videoId":"bad",' + BODY[1:], '{"proof":"bad",' + BODY[1:],
                '{"channelId":"bad",' + OBS_BODY[1:], json.dumps(SOURCE | {"channelId": CHANNEL}),
                json.dumps(dict(videoId=VIDEO, channelId=CHANNEL, privacy="unlisted")),
                json.dumps(SOURCE | {"cookies": "session=example"}),
                json.dumps(SOURCE | {"channelId": "other"}), json.dumps(SOURCE | {"privacy": "private"}),
            ]:
                self.response(app, 400, body=body)
            for bad in [None, 123, VIDEO + "\n", VIDEO[:-1], "https://www.youtube.com/watch?v=" + VIDEO]:
                self.response(app, 400, body=json.dumps(SOURCE | {"videoId": bad}))
            for bad in [None, 123, "", CHANNEL, PROOF + "\n", PROOF[:-1], PROOF + "0", PROOF[1:],
                        PROOF[:-1] + "F", PROOF[:-1] + "g"]:
                self.response(app, 400, body=json.dumps(SOURCE | {"proof": bad}))
            for bad in [None, 123, "", PROOF, CHANNEL + "\n", CHANNEL[:-1], "XX" + "a" * 22]:
                self.response(app, 400, body=json.dumps(dict(videoId=VIDEO, channelId=bad)))
            app.command.assert_not_called()

    def test_extractor_constraints(self):
        ydl = Mock()
        info = dict(id=VIDEO, channel_id=CHANNEL, availability="unlisted", live_status="not_live",
                    description=PROOF, formats=[dict(url="https://media.googlevideo.com/a")])
        ydl.extract_info.return_value = info
        self.assertEqual(download.youtube(ydl, VIDEO, PROOF), info)
        ydl.extract_info.assert_called_once_with(
            "https://www.youtube.com/watch?v=" + VIDEO, process=False, download=False
        )
        for description in [f"{PROOF}\nclip", f"clip\n{PROOF}", f"clip\r\n{PROOF}\r\nmore"]:
            public = info | dict(availability="public", description=description)
            ydl.extract_info.return_value = public
            self.assertEqual(download.youtube(ydl, VIDEO, PROOF), public)
        for availability in ["public", "unlisted"]:
            upload = info | dict(availability=availability, description=None)
            ydl.extract_info.return_value = upload
            self.assertEqual(download.youtube(ydl, VIDEO, CHANNEL), upload)
        for invalid in [
            dict(channel_id=None), dict(channel_id=123), dict(channel_id=CHANNEL[:-1]),
            dict(channel_id="XX" + "a" * 22), dict(availability="private"), dict(availability=None),
            dict(availability="needs_auth"), dict(age_limit=18), dict(id="other"), dict(_type="playlist"),
            dict(live_status="is_live"), dict(live_status="is_upcoming"), dict(is_live=True),
            dict(has_drm=True), dict(formats=[dict(url="https://media.googlevideo.com/a", has_drm=True)]),
            dict(formats=[dict(url="https://other.invalid")]),
        ]:
            ydl.extract_info.return_value = info | invalid
            for expected in [PROOF, CHANNEL]:
                with self.subTest(invalid=invalid, expected=expected):
                    with self.assertRaises(SystemExit) as rejected:
                        download.youtube(ydl, VIDEO, expected)
                    self.assertEqual(rejected.exception.code, download.UNAVAILABLE)

    def test_upload_receipt_mismatch_stops_before_processing(self):
        with patch("yt_dlp.YoutubeDL") as factory:
            ydl = factory.return_value.__enter__.return_value
            for video, channel in [(VIDEO.lower(), CHANNEL), (VIDEO, CHANNEL.upper())]:
                ydl.extract_info.return_value = dict(
                    id=video, channel_id=channel, availability="public", live_status="not_live",
                    description=f"{CHANNEL}\n{PROOF}", formats=[dict(url="https://media.googlevideo.com/a")],
                )
                with self.assertRaises(SystemExit) as rejected:
                    download.fetch(VIDEO, CHANNEL)
                self.assertEqual(rejected.exception.code, download.UNAVAILABLE)
            ydl.process_video_result.assert_not_called()
            ydl.dl.assert_not_called()

    def test_missing_description_proof_stops_before_processing(self):
        with patch("yt_dlp.YoutubeDL") as factory:
            ydl = factory.return_value.__enter__.return_value
            for description in [None, "", [PROOF], PROOF[:-1] + "0", f"code: {PROOF}",
                                f"{PROOF} more", f" {PROOF}", f"{PROOF} "]:
                ydl.extract_info.return_value = dict(
                    id=VIDEO, channel_id=CHANNEL, availability="public", live_status="not_live",
                    title=PROOF, description=description, formats=[dict(url="https://media.googlevideo.com/a")],
                )
                with self.subTest(description=description):
                    with self.assertRaises(SystemExit) as rejected:
                        download.fetch(VIDEO, PROOF)
                    self.assertEqual(rejected.exception.code, download.UNAVAILABLE)
            ydl.process_video_result.assert_not_called()
            ydl.dl.assert_not_called()

    def test_oversized_combined_tracks(self):
        limit = self.video.stat().st_size + self.audio.stat().st_size - 1
        with fixture_server(self.video, SECRET, audio=self.audio) as app:
            with patch.object(download, "MAX_BYTES", limit):
                self.response(app, 413)

    def test_failure_limits_and_cleanup(self):
        with fixture_server(self.source, SECRET) as app, tempfile.TemporaryDirectory() as tmp:
            with patch.object(tempfile, "tempdir", tmp), patch.object(server, "TIMEOUT", 0.3):
                for script, status in [
                    ("raise SystemExit(22)", 422),
                    ("raise RuntimeError('sensitive diagnostic')", 502),
                    (f"open('clip.mp4','wb').truncate({download.MAX_BYTES + 1})", 413),
                    ("import time; time.sleep(10)", 504),
                ]:
                    app.command = lambda *_: [sys.executable, "-c", script]
                    self.response(app, status)
                    self.assertTrue(app.busy.acquire(timeout=1))
                    app.busy.release()
                    self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_busy_and_disconnect(self):
        with fixture_server(self.source, SECRET) as app, tempfile.TemporaryDirectory() as tmp:
            with patch.object(tempfile, "tempdir", tmp):
                app.command = lambda *_: [sys.executable, "-c", "open('part', 'w'); import time; time.sleep(10)"]
                conn = request(app)
                for _ in range(100):
                    if list(Path(tmp).glob("*/part")):
                        break
                    time.sleep(0.01)
                self.assertTrue(list(Path(tmp).glob("*/part")))
                self.response(app, 429)
                conn.close()
                self.assertTrue(app.busy.acquire(timeout=1))
                self.assertEqual(list(Path(tmp).iterdir()), [])


if __name__ == "__main__":
    if sys.argv[1:2] == ["fixture"]:
        download.youtube = fixture
        download.MAX_BYTES = int(sys.argv[4])
        download.main(*sys.argv[2:4])
    else:
        unittest.main()
