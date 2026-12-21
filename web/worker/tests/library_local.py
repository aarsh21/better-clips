"""Local identity and resumable YouTube upload fixture. No channel APIs."""

import base64
import hashlib
import json
import os
import secrets
import sqlite3
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

BASE = os.environ.get('CLIPS_TEST_ORIGIN', 'http://localhost:8787')
assert urlsplit(BASE).hostname in ('localhost', '127.0.0.1')
ROOT = BASE + '/api/library'
CALLBACK = BASE + '/api/youtube/callback'
UPLOAD = '/upload/youtube/v3/videos'
SCOPE = 'https://www.googleapis.com/auth/youtube.upload'
VIDEO = 'AbCd_123-45'
CHANNEL = 'UC' + 'a' * 22


def digest(value):
    return base64.urlsafe_b64encode(hashlib.sha256(value.encode()).digest()).decode().rstrip('=')


class Identity(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data, location=None, status=None):
        body = json.dumps(data).encode()
        self.send_response(status or (302 if location else 200))
        if location:
            self.send_header('Location', location)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        uri = urlsplit(self.path)
        self.server.calls.append(uri.path)
        if uri.path == '/v1/userinfo':
            assert self.headers['Authorization'] == 'Bearer ' + self.server.token
            sub = self.server.subject
            return self.reply(dict(sub=sub, email=sub+'@example.org', email_verified=True))
        assert uri.path == '/o/oauth2/v2/auth'
        q = parse_qs(uri.query)
        pairing = 'access_type' in q
        assert q['scope'] == ['openid email ' + SCOPE if pairing else 'openid email']
        if pairing:
            assert q['access_type'] == ['offline'] and 'consent' in q['prompt'][0]
        assert q['redirect_uri'] == [CALLBACK] and q['code_challenge_method'] == ['S256']
        code = secrets.token_urlsafe()
        self.server.codes[code] = (q['code_challenge'][0], pairing)
        self.reply({}, CALLBACK+'?'+urlencode(dict(state=q['state'][0],code=code)))

    def do_POST(self):
        uri = urlsplit(self.path)
        self.server.calls.append(uri.path)
        if uri.path == UPLOAD:
            assert self.headers['Authorization'] == 'Bearer ' + self.server.access
            assert self.headers['X-Upload-Content-Type'] == 'video/mp4'
            assert parse_qs(uri.query)['uploadType'] == ['resumable']
            details = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            assert details['status']['privacyStatus'] == 'unlisted'
            assert isinstance(details['status']['selfDeclaredMadeForKids'], bool)
            self.server.details = details
            self.server.size = int(self.headers['X-Upload-Content-Length'])
            self.server.original = bytearray()
            self.server.puts = []
            self.server.session = '/session/' + secrets.token_hex()
            return self.reply({}, f'http://127.0.0.1:{self.server.server_port}' + self.server.session, 200)
        assert uri.path == '/token'
        form = parse_qs(self.rfile.read(int(self.headers['Content-Length'])).decode())
        if form['grant_type'] == ['refresh_token']:
            assert form['refresh_token'] == [self.server.refresh]
            self.server.access = secrets.token_urlsafe()
            return self.reply(dict(access_token=self.server.access, expires_in=3600))
        assert form['grant_type'] == ['authorization_code']
        assert form['redirect_uri'] == [CALLBACK]
        challenge, pairing = self.server.codes.pop(form['code'][0])
        assert challenge == digest(form['code_verifier'][0])
        self.server.token = secrets.token_urlsafe()
        if pairing:
            self.server.refresh = secrets.token_urlsafe()
            return self.reply(dict(access_token=self.server.token,refresh_token=self.server.refresh,scope='openid email '+SCOPE))
        self.reply(dict(access_token=self.server.token))

    def do_PUT(self):
        assert self.path == self.server.session
        self.server.puts.append(self.headers['Content-Range'])
        assert self.headers['Authorization'] == 'Bearer ' + self.server.access
        target = self.server.original
        size = self.server.size
        length = int(self.headers.get('Content-Length', '0'))
        if length:
            assert self.headers['Content-Range'] == f'bytes {len(target)}-{len(target)+length-1}/{size}'
            body = self.rfile.read(length)
            if self.server.expire_access:
                self.server.expire_access = False
                self.server.access = 'expired'
                return self.reply({'error': {'code': 401, 'message': 'Invalid Credentials'}}, status=401)
            target.extend(body)
        else:
            assert self.headers['Content-Range'] == f'bytes */{size}'
        if len(target) < size:
            self.send_response(308)
            if target:
                self.send_header('Range', f'bytes=0-{len(target)-1}')
            self.send_header('Content-Length','0')
            self.end_headers()
            return
        assert len(target) == size
        if (length and self.server.lose_reply) or (not length and self.server.lose_probe):
            # Commit the last bytes, then close without sending the receipt.
            if length:
                self.server.lose_reply = False
            else:
                self.server.lose_probe = False
            self.close_connection = True
            return
        if self.server.replay:
            self.server.replay.write_bytes(target)
        status = {**self.server.details['status'], **self.server.status_override}
        self.reply(dict(id=VIDEO, snippet=dict(channelId=CHANNEL), status=status),status=201)


@contextmanager
def identity(replay=None, port=9393):
    with ThreadingHTTPServer(('127.0.0.1', port), Identity) as server:
        server.replay = replay
        server.expire_access = server.lose_reply = server.lose_probe = False
        server.status_override = {}
        server.codes, server.calls, server.subject = {}, [], 'racer'
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield server
        finally:
            server.shutdown()


def pair(client):
    verifier = secrets.token_urlsafe(48)
    state = secrets.token_hex()
    url = ROOT+'/connect?'+urlencode(dict(purpose='pair',obs_port=3456,obs_state=state,obs_challenge=digest(verifier)))
    for step in range(3):
        res = client.get(url, max_redirects=0)
        assert res.status == 302
        if step != 1:
            cookie = res.headers['set-cookie']
            assert 'clips_login=' in cookie and 'Path=/api/youtube/callback;' in cookie
            assert ('Max-Age=0' in cookie) == (step == 2)
        url = res.headers['location']
    assert url.startswith('http://127.0.0.1:3456/callback?')
    q = parse_qs(urlsplit(url).query)
    assert q['state'] == [state]
    assert "code" in q, q.get("error_description")
    exchange = ROOT+'/obs/exchange'
    payload = dict(code=q['code'][0], verifier=verifier)
    assert client.post(exchange, data={**payload,'verifier':'z'*48}).status == 401
    receipt = client.post(exchange,data=payload).json()
    assert client.post(exchange,data=payload).status == 401
    assert receipt['email'] == 'racer@example.org'
    auth = {'Authorization':'Bearer '+receipt['uploadToken']}
    assert client.get(ROOT+'/obs/status',headers=auth).json()['accountId'] == receipt['accountId']
    assert client.get(BASE+'/api/clips',headers=auth).status == 401
    return auth


def seed(client, auth, source):
    if probe := os.getenv('CLIPS_UPLOAD_PROBE'):
        editor = subprocess.check_output([probe,BASE,str(source)],input=auth['Authorization'][7:]+'\n',text=True).strip()
        assert editor.startswith(BASE+'/apps/?edit=')
        return editor.split('=')[-1]
    payload = source.read_bytes()
    start = client.post(ROOT+'/obs/upload/start', headers=auth, data=dict(size=len(payload),title='Practice lap',madeForKids=False,
        description='Turn three.',category='Time trials',recordedAt='2026-12-01T12:00:00Z'))
    assert start.ok, start.status
    target = start.json()
    clip = target['clipId']
    url = ROOT+'/obs/upload/'+clip
    assert target['sessionUrl'] == url
    assert client.get(BASE+'/api/clips').json()['clips'] == []
    headers = {**auth,'Content-Type':'video/mp4'}
    query = {**headers,'Content-Range':f'bytes */{len(payload)}'}
    assert client.put(url,headers=query,max_redirects=0).status == 308
    chunk = 8*1024*1024
    for offset in range(0,len(payload),chunk):
        body = payload[offset:offset+chunk]
        end = offset+len(body)
        headers['Content-Range'] = f'bytes {offset}-{end-1}/{len(payload)}'
        res = client.put(url,headers=headers,data=body,max_redirects=0)
        recovered = client.put(url,headers=query,max_redirects=0)
        if end<len(payload):
            assert res.status == recovered.status == 308
            assert res.headers['range'] == recovered.headers['range'] == f'bytes=0-{end-1}'
        else:
            assert res.json() == recovered.json() == {'id':clip}
    for _ in range(2):
        result = client.post(ROOT+'/obs/upload/complete',headers=auth,data={'clipId':clip})
        assert result.json()['url'] == BASE+'/apps/?edit='+clip
    return clip


def seed_with_recovery(client, auth, source, google):
    google.expire_access = google.lose_reply = True
    clip = seed(client, auth, source)
    assert not google.expire_access and not google.lose_reply
    size = source.stat().st_size
    chunk = 8*1024*1024
    assert size > chunk
    query = f'bytes */{size}'
    first = f'bytes 0-{chunk-1}/{size}'
    # Python also probes on entry and between chunks; the native transport doesn't.
    puts = google.puts
    start = puts.index(first)
    assert puts[start:start+3] == [first, query, first]
    assert [p for p in puts if p != query] == [first] + [
        f'bytes {i}-{min(size,i+chunk)-1}/{size}' for i in range(0,size,chunk)]
    assert puts[-1] == query
    assert google.original == source.read_bytes()
    assert client.get(ROOT+'/obs/status',headers=auth).ok
    return clip


@contextmanager
def local_db():
    path, = [p for p in Path('web/.wrangler/state/v3/d1').glob('**/*.sqlite') if p.name != 'metadata.sqlite']
    db = sqlite3.connect(path, timeout=10)
    try:
        yield db
        db.commit()
    finally:
        db.close()


def obs_expires(clip):
    with local_db() as db:
        row = db.execute('SELECT expires FROM obs_uploads WHERE id=?', (clip,)).fetchone()
    return row[0] if row else None


def set_obs_expires(clip, expires):
    with local_db() as db:
        db.execute('UPDATE obs_uploads SET expires=? WHERE id=?', (expires, clip))


def cleanup_obs(before):
    with local_db() as db:
        db.execute('DELETE FROM obs_uploads WHERE expires<=?', (before,))


def check_obs_expiry(client, auth, source, google):
    """A finalized upload stays recoverable until Google's session expires."""
    payload = source.read_bytes()
    size = len(payload)
    chunk = 8 * 1024 * 1024
    day = 86400000
    assert size > chunk
    start = client.post(ROOT+'/obs/upload/start', headers=auth, data=dict(
        size=size, title='Expiry check', madeForKids=False, description='Keep the row.',
        category='Time trials', recordedAt='2026-12-01T12:00:00Z'))
    assert start.ok, start.status
    clip = start.json()['clipId']
    url = ROOT+'/obs/upload/'+clip
    headers = {**auth, 'Content-Type': 'video/mp4'}
    query = {**headers, 'Content-Range': f'bytes */{size}'}

    # Ordinary checkpoint: a 401 refresh renews the row's one-day lease.
    soon = int(time.time() * 1000) + 10000
    set_obs_expires(clip, soon)
    google.expire_access = True
    res = client.put(url, headers={**headers, 'Content-Range': f'bytes 0-{chunk-1}/{size}'},
                     data=payload[:chunk], max_redirects=0)
    assert res.status == 308 and res.headers['range'] == f'bytes=0-{chunk-1}', res.status
    assert not google.expire_access
    now = int(time.time() * 1000)
    expires = obs_expires(clip)
    assert expires and now + 23 * 3600 * 1000 <= expires <= now + 25 * 3600 * 1000, expires
    cleanup_obs(soon + 1000)
    assert obs_expires(clip) == expires

    # Final checkpoint: once finalAttempted is set, keep the row for Google's
    # one-week session lifetime even when the receipt is lost.
    soon = int(time.time() * 1000) + 10000
    set_obs_expires(clip, soon)
    google.lose_reply = google.lose_probe = True
    res = client.put(url, headers={**headers, 'Content-Range': f'bytes {chunk}-{size-1}/{size}'},
                     data=payload[chunk:], max_redirects=0)
    assert res.status == 502, res.status
    assert not google.lose_reply and not google.lose_probe
    now = int(time.time() * 1000)
    expires = obs_expires(clip)
    assert expires and now + 6 * day <= expires <= now + 8 * day, expires
    cleanup_obs(soon + 1000)
    assert obs_expires(clip) == expires

    # OBS's retry query must still recover the receipt after the old 24h expiry.
    res = client.put(url, headers=query, max_redirects=0)
    assert res.ok and res.json() == {'id': clip}, res.status
    assert obs_expires(clip) is None
    return clip


if __name__ == '__main__':
    # Interactive OBS lab: feed the captured upload back through the local importer.
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'importer'))
    from test_importer import fixture_server
    replay = Path(sys.argv[1])
    with identity(replay), fixture_server(replay, os.environ['YOUTUBE_IMPORT_SECRET'], ('127.0.0.1', 9394)):
        threading.Event().wait()
