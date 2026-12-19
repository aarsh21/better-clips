"""Private Linux service for Worker-issued challenges and confirmed OBS uploads."""

import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import threading
import time

if __package__:
    from . import download
else:
    import download

TIMEOUT = 80


class Importer(ThreadingHTTPServer):
    def __init__(self, address, secret):
        if len(secret) < 32 or not all("!" <= c <= "~" for c in secret):
            raise ValueError("Set YOUTUBE_IMPORT_SECRET to at least 32 ASCII token characters")
        self.authorization = f"Bearer {secret}".encode()
        self.busy = threading.Lock()
        self.connections = threading.BoundedSemaphore(8)
        super().__init__(address, Handler)

    def handle_error(self, request, client_address):
        # socketserver otherwise logs the peer address and traceback on disconnect.
        pass

    def process_request(self, request, client_address):
        self.connections.acquire()
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()

    def command(self, video_id, proof_or_channel):
        return [sys.executable, "-I", download.__file__, video_id, proof_or_channel]


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass  # Even a malformed request line could contain sensitive data.

    def send_error(self, code, *args):
        self.send_response_only(code if code in (401, 413, 422, 429, 502, 503, 504) else 400)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def authorized(self):
        auth = self.headers.get_all("Authorization", [])
        return len(auth) == 1 and hmac.compare_digest(auth[0].encode(), self.server.authorization)

    def do_GET(self):
        if not self.authorized():
            return self.send_error(401)
        if (
            self.path != "/ready" or "Cookie" in self.headers or "Transfer-Encoding" in self.headers
            or self.headers.get_all("Content-Length", []) not in ([], ["0"])
        ):
            return self.send_error(400)
        try:
            with tempfile.TemporaryDirectory() as directory:
                command = [sys.executable, "-IB", download.__file__, "--ready"]
                status = self.run_child(command, directory, time.monotonic() + 5)
        except OSError:
            return self.send_error(503)
        if status is None:
            return  # Disconnected or already sent a timeout.
        if status:
            return self.send_error(503)
        self.send_response_only(204)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_POST(self):
        if not self.authorized():
            return self.send_error(401)
        lengths = self.headers.get_all("Content-Length", [])
        if (
            self.path != "/import" or self.headers.get_content_type() != "application/json"
            or "Cookie" in self.headers or "Transfer-Encoding" in self.headers or len(lengths) != 1
            or not lengths[0].isdecimal() or len(lengths[0]) > 3 or int(lengths[0]) > 128
        ):
            return self.send_error(400)
        try:
            raw = self.rfile.read(int(lengths[0]))
            # Preserve duplicate keys instead of silently trusting the last value.
            body = json.loads(raw.decode(), object_pairs_hook=tuple)
            if len(raw) != int(lengths[0]) or not isinstance(body, tuple):
                return self.send_error(400)
            fields = dict(body)
            video_id = fields.get("videoId")
            if not isinstance(video_id, str) or not download.VIDEO_ID.fullmatch(video_id):
                return self.send_error(400)
            if len(body) == 1:  # Only videoId, no challenge or upload receipt.
                return self.send_error(422)
            if len(body) != 2:
                return self.send_error(400)
            if "channelId" in fields:
                # Only the private Worker may supply a channel from its stored upload receipt.
                proof_or_channel = fields["channelId"]
                pattern = download.CHANNEL_ID
            else:
                proof_or_channel = fields.get("proof")
                pattern = download.PROOF
            if not isinstance(proof_or_channel, str) or not pattern.fullmatch(proof_or_channel):
                return self.send_error(400)
        except (ValueError, TimeoutError):
            return self.send_error(400)
        if not self.server.busy.acquire(blocking=False):
            return self.send_error(429)
        try:
            with tempfile.TemporaryDirectory() as directory:
                self.serve_clip(self.server.command(video_id, proof_or_channel), Path(directory))
        except (ConnectionError, TimeoutError):
            pass  # Never retry a partial stream.
        except OSError:
            self.send_error(502)
        finally:
            self.server.busy.release()

    def run_child(self, command, directory, deadline):
        disconnected = select.poll()
        disconnected.register(self.connection, select.POLLRDHUP)
        with subprocess.Popen(
            command, cwd=directory, start_new_session=True,
            env={"PATH": os.environ.get("PATH", ""), "HOME": str(directory),
                 "TMPDIR": str(directory), "YTDLP_NO_PLUGINS": "1"},
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ) as child:
            try:
                while child.poll() is None:
                    if disconnected.poll(100):
                        return
                    if time.monotonic() >= deadline:
                        return self.send_error(504)
            finally:
                if child.returncode is None:
                    os.killpg(child.pid, signal.SIGKILL)  # Include Node and FFmpeg.
        return child.returncode

    def serve_clip(self, command, directory):
        deadline = time.monotonic() + TIMEOUT
        status = self.run_child(command, directory, deadline)
        if status is None:
            return
        if status:
            statuses = {download.TOO_LARGE: 413, download.UNAVAILABLE: 422}
            return self.send_error(statuses.get(status, 502))
        with (directory / download.OUTPUT).open("rb") as clip:
            size = os.fstat(clip.fileno()).st_size
            if not 0 < size <= download.MAX_BYTES:
                return self.send_error(413 if size else 422)
            self.send_response_only(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            while chunk := clip.read(256 * 1024):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return
                self.connection.settimeout(remaining)
                self.wfile.write(chunk)


if __name__ == "__main__":
    address = ("0.0.0.0", int(os.getenv("PORT", "8080")))
    with Importer(address, os.getenv("YOUTUBE_IMPORT_SECRET", "")) as server:
        server.serve_forever()
