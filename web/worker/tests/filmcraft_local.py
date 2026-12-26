"""Run on a fresh local database with the web workflow's loopback settings."""
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit
from library_local import (
    BASE,
    ROOT,
    UPLOAD,
    check_obs_expiry,
    clip_row,
    delete_edit_jobs,
    edit_cancel,
    edit_complete,
    edit_delete,
    edit_probe,
    edit_put,
    edit_start,
    edit_start_race,
    execute_db,
    identity,
    pair,
    r2_blobs,
    run_cleanup,
    seed,
    seed_with_recovery,
    valid_mp4,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'importer'))
from test_importer import fixture_server, VIDEO, CHANNEL


def check_quick_edit(page, source, out):
    page.goto(f"{BASE}/apps/?edit=new")
    picker = page.locator('input[type=file][accept*="video/mp4"]')
    picker.set_input_files(source)
    page.locator('button:enabled:text-is("Preview and save MP4")').wait_for()
    page.get_by_role('button', name='Preview and save MP4').click()
    page.get_by_role('heading', name='Preview MP4').wait_for()
    assert not page.get_by_role('button',name='Save to device and library').count()
    page.keyboard.press('Escape')
    # Each Page key moves 10% of the four-second source. Keep 0.8 to 2.8 s.
    for _ in range(2):
        page.get_by_role("slider", name="Start", exact=True).press("PageUp")
    for _ in range(3):
        page.get_by_role("slider", name="End", exact=True).press("PageDown")
    page.get_by_role("button", name="Shorts · 9:16").click()
    page.get_by_label("Text overlay").fill("Final lap")
    page.reload()
    page.get_by_role("button", name="Relink MP4").wait_for()
    picker.set_input_files(source)
    page.get_by_text("2.00 s selected").wait_for()
    assert page.get_by_label("Text overlay").input_value() == "Final lap"
    page.get_by_role("button", name="Export MP4").click()
    save = page.get_by_role("link", name="Save MP4")
    save.wait_for(timeout=120000)
    with page.expect_download() as download:
        save.click()
    output = out / "Short.mp4"
    download.value.save_as(output)
    streams = probe(output)
    assert any(
        s["codec_name"] == "h264" and s["nb_read_frames"] == "48"
        and s["width"] * 16 == s["height"] * 9 for s in streams
    ), streams
    assert any(s["codec_name"] == "aac" for s in streams)


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-count_frames", "-show_entries",
        "stream=codec_name,nb_read_frames,width,height", "-of", "json", str(path),
    ]))["streams"]


def check_edit_upload_cancel(client, headers):
    """A: cancelling a pending edit frees its reservation from the quota."""
    jobs = []
    try:
        jobs = [str(uuid.uuid4()) for _ in range(32)]
        clips = []
        for job in jobs:
            res = edit_start(client, headers, job, 64)
            assert res.status == 200, (res.status, res.text())
            clips.append(res.json()['clipId'])
        full = edit_start(client, headers, str(uuid.uuid4()), 64)
        assert full.status == 409 and 'Library full' in full.json()['error'], (
            full.status, full.text()
        )
        res = edit_cancel(client, headers, jobs[0])
        assert res.status == 200 and res.json() == {'ok': True}, (
            res.status, res.text()
        )
        row = clip_row(clips[0])
        assert row and row['deleting'] == 1 and row['expires'] == 0, row
        job = str(uuid.uuid4())
        jobs.append(job)
        res = edit_start(client, headers, job, 64)
        assert res.status == 200, (res.status, res.text())
    finally:
        delete_edit_jobs(jobs)


def check_edit_upload_renew(client, headers):
    """B: an expired pending upload is renewed in place with a new MPU."""
    job = str(uuid.uuid4())
    try:
        res = edit_start(client, headers, job, 64)
        assert res.status == 200, (res.status, res.text())
        clip = res.json()['clipId']
        before = clip_row(clip)
        assert before and before['upload_id'] and before['expires'] > 0, before
        assert execute_db('UPDATE clips SET expires=0 WHERE id=?', (clip,)) == 1
        res = edit_start(client, headers, job, 64)
        assert res.status == 200 and res.json()['clipId'] == clip, (
            res.status, res.text()
        )
        after = clip_row(clip)
        assert after and after['upload_id'] != before['upload_id'], (before, after)
        assert after['expires'] > 0 and after['parts'] == '[]', after
        assert after['deleting'] == 0, after
        probe = edit_probe(client, headers, clip, 64)
        assert probe.status == 308, (probe.status, probe.text())
    finally:
        delete_edit_jobs([job])


def check_edit_upload_race(client, headers):
    """C: concurrent starts for one job all answer with the same clip ID."""
    jobs = []
    try:
        for _ in range(3):
            job = str(uuid.uuid4())
            jobs.append(job)
            results = edit_start_race(client, headers, job, 64)
            assert all(status == 200 for status, _ in results), results
            ids = {body.get('clipId') for _, body in results}
            assert len(ids) == 1, results
    finally:
        delete_edit_jobs(jobs)


def check_edit_upload_cleanup(client, headers):
    """D: cleanup marks expired pending rows first, then deletes them next run;
    deleting a completed clip removes its object and row immediately."""
    jobs = []
    try:
        job = str(uuid.uuid4())
        jobs.append(job)
        res = edit_start(client, headers, job, 64)
        assert res.status == 200, (res.status, res.text())
        expired = res.json()['clipId']
        assert execute_db('UPDATE clips SET expires=0 WHERE id=?', (expired,)) == 1
        run_cleanup(client)
        for _ in range(50):
            row = clip_row(expired)
            if not row or row['deleting'] == 1:
                break
            time.sleep(0.1)
        assert row and row['deleting'] == 1, row
        run_cleanup(client)
        for _ in range(50):
            if clip_row(expired) is None:
                break
            time.sleep(0.1)
        assert clip_row(expired) is None

        job = str(uuid.uuid4())
        jobs.append(job)
        payload = valid_mp4(64)
        res = edit_start(client, headers, job, len(payload))
        assert res.status == 200, (res.status, res.text())
        completed = res.json()['clipId']
        before = r2_blobs()
        res = edit_put(client, headers, completed, payload)
        assert res.status == 200 and res.json() == {'id': completed}, (
            res.status, res.text()
        )
        assert clip_row(completed)['upload_id'] is None
        assert r2_blobs() != before
        res = edit_complete(client, headers, completed)
        assert res.status == 200, (res.status, res.text())
        res = edit_delete(client, headers, completed)
        assert res.status == 200, (res.status, res.text())
        assert clip_row(completed) is None
        assert r2_blobs() == before
        assert client.get(BASE + '/api/clips/' + completed + '/media', headers=headers).status == 404
    finally:
        delete_edit_jobs(jobs)


def exercise():
    from playwright.sync_api import sync_playwright

    out = Path(".amp/in/artifacts/filmcraft")
    out.mkdir(parents=True, exist_ok=True)
    source = out / "Practice lap.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            "web/dist/client/home/coast.mp4",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660",
            "-t",
            "4",
            "-vf", "scale=640:360,fps=24",
            "-map", "0:v", "-map", "1:a",
            "-c:v",
            "libx264",
            "-bf",
            "0",
            "-c:a",
            "aac",
            str(source),
        ],
        check=True,
    )
    # Exercise a full 8 MiB part plus a short part using a valid MP4 free box.
    with source.open('ab') as f:
        f.write((8388608).to_bytes(4,'big')+b'free'+bytes(8388600))
    with identity() as google, sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=shutil.which('chromium'),args=['--enable-unsafe-swiftshader','--use-angle=swiftshader'])
        page=browser.new_page(viewport={'width':1366,'height':820},color_scheme='dark',timezone_id='UTC')
        page.set_default_timeout(12000)
        page.on('dialog',lambda dialog:dialog.accept())
        external=[]
        embeds=[]
        def offline(route):
            uri = urlsplit(route.request.url)
            if uri.hostname == 'i.ytimg.com' and uri.path == f'/vi/{VIDEO}/mqdefault.jpg':
                embeds.append('thumbnail')
                return route.fulfill(path='web/dist/client/home/coast.webp',content_type='image/webp')
            if uri.hostname == 'www.youtube-nocookie.com' and uri.path == f'/embed/{VIDEO}':
                embeds.append('player')
                return route.fulfill(content_type='text/html',body='<body style="background:#151515;color:white">Offline YouTube player fixture</body>')
            external.append(uri.hostname)
            route.abort()
        page.context.route(re.compile(r'^https://'),offline)
        client=page.context.request
        page.goto(BASE+'/apps/')
        login=page.get_by_role('link',name='Sign in with Google')
        login.wait_for()
        page.screenshot(path=out/'signin.png')
        login.click()
        page.wait_for_url(BASE+'/apps/')
        page.get_by_role('link',name='Import video').wait_for()
        page.screenshot(path=out/'empty.png')
        auth=pair(client)
        headers={'Origin':BASE,'X-Clips-Account':'google:racer'}
        assert client.post(ROOT+'/upload/start', headers=auth, data={}).status==401
        assert client.post(ROOT+'/obs/upload/start', headers=headers, data={}).status==401
        raw=dict(title='Raw',size=source.stat().st_size,recordedAt='2026-01-01',jobId='a'*36)
        assert client.post(ROOT+'/upload/start', headers=headers, data=raw).status==400
        assert client.post(ROOT+'/obs/upload/start', headers=auth, data={**raw,'category':'','description':''}).status==400
        # YouTube may override the requested visibility or audience. Neither
        # result should start a download, even through a direct editor URL.
        for override in [{'privacyStatus':'private'}, {'madeForKids':True}]:
            google.status_override=override
            restricted=seed(client,auth,source)
            item=BASE+'/api/clips/'+restricted
            receipt=client.get(item).json()
            assert receipt['privacy']==override.get('privacyStatus','unlisted')
            assert receipt['madeForKids']==int('madeForKids' in override)
            assert receipt['autoImport']==0
            assert client.post(ROOT+'/import/'+restricted,headers=headers).status==404
            assert client.delete(item,headers=headers).ok
        google.status_override={}
        clip=seed_with_recovery(client,auth,source,google)
        assert google.details['snippet']['title']=='Practice lap'
        assert google.details['status']=={'privacyStatus':'unlisted','selfDeclaredMadeForKids':False}
        original=client.get(BASE+'/api/clips/'+clip).json()
        assert original['videoId']==VIDEO and original['privacy']=='unlisted' and original['autoImport']==1
        media=BASE+'/api/clips/'+clip+'/media'
        assert client.get(media).status==404
        assert client.get(media,headers=auth).status==401
        login_calls=['/o/oauth2/v2/auth','/token','/v1/userinfo']
        upload_calls=login_calls*2+['/token',UPLOAD]*3+['/token']
        assert google.calls==upload_calls,google.calls
        # Only seed() varies by transport. CI continues through both editors
        # with the native upload; standalone runs still cover the full flow.
        if sys.argv[1:] == ['--transport-only']:
            assert not external,external
            browser.close()
            return
        expiry=check_obs_expiry(client,auth,source,google)
        assert client.delete(BASE+'/api/clips/'+expiry,headers=headers).ok
        page.reload()
        page.get_by_text('Practice lap',exact=True).first.wait_for()
        page.wait_for_function('document.querySelector("img[src*=ytimg]")?.naturalWidth > 0')
        page.screenshot(path=out/'library.png')
        page.locator('[data-clip-key]').first.click()
        dialog=page.get_by_role('dialog')
        dialog.locator('iframe[src*="youtube-nocookie.com/embed/'+VIDEO+'"]').wait_for()
        dialog.frame_locator('iframe').get_by_text('Offline YouTube player fixture').wait_for()
        assert 'thumbnail' in embeds and 'player' in embeds
        assert dialog.get_by_role('link',name='Watch on YouTube').get_attribute('href')=='https://youtu.be/'+VIDEO
        page.screenshot(path=out/'viewer.png')
        with fixture_server(source,os.environ['YOUTUBE_IMPORT_SECRET'],('127.0.0.1',9394)) as service:
            calls=[]
            command=service.command
            def prepare(video,channel):
                calls.append((video,channel))
                return command(video,channel)
            service.command=prepare
            dialog.get_by_role('link',name='Edit in FilmCraft').click()
            page.get_by_text('4.00 s selected').wait_for(timeout=30000)
            assert calls==[(VIDEO,CHANNEL)]
        r2=Path('web/.wrangler/state/v3/r2')
        assert not list(r2.glob('**/blobs/*'))
        page.screenshot(path=out/'quick.png')
        page.get_by_role("button", name="Open full FilmCraft").click()
        page.locator('iframe[title="FilmCraft video editor"]').wait_for()
        export = page.get_by_role("button", name="Export MP4")
        page.wait_for_selector(
            'button:enabled:text-is("Export MP4")', timeout=90000
        )
        export.click()
        page.get_by_role('heading',name='Preview MP4').wait_for(timeout=120000)
        assert not page.get_by_role('button',name='Save to device and library').count()
        page.keyboard.press('Escape')
        frame = page.locator('iframe[title="FilmCraft video editor"]').element_handle().content_frame()
        frames = frame.evaluate("""async () => {
          const run = (cmd, args={}) => filmcraft.execute(cmd, args);
          const before = await run('sequence.inspect');
          const clip = before.video.flatMap(t => t.items)[0].clip;
          await run('timeline.trim',{clip,edge:'out',mode:'regular',deltaFrames:-24});
          return [before.durationFrames,(await run('sequence.inspect')).durationFrames];
        }""")
        assert frames == [96, 72], frames
        page.screenshot(path=out / "timeline.png")
        export.click()
        page.get_by_role("heading", name="Review your cut").wait_for(timeout=120000)
        page.get_by_label('Video title').fill('Final corner')
        page.get_by_role('textbox',name='Description',exact=True).fill('Last lap.')
        assert not page.get_by_role('link',name='Open YouTube upload').count()
        page.screenshot(path=out/'review.png')
        # Lose the last ACK after R2 commits. The browser must probe, not duplicate.
        dropped=[]
        def drop(route):
            assert route.fetch().ok
            dropped.append(True)
            route.abort()
        page.route(re.compile(r'/api/library/upload/[0-9a-f-]{36}$'),drop,times=1)
        downloads=[]
        page.on('download',downloads.append)
        with page.expect_download() as download:
            page.get_by_role('button',name='Save to device and library').click()
        cut=out/'cut.mp4'
        download.value.save_as(cut)
        streams=probe(cut)
        assert any(s['codec_name']=='h264' and s['nb_read_frames']=='72' for s in streams)
        assert any(s['codec_name']=='aac' for s in streams)
        page.get_by_text('Saved privately').first.wait_for()
        assert dropped == [True] and len(downloads)==1
        assert list(r2.glob('**/blobs/*')), 'Expected a rendered edit in local R2'
        page.screenshot(path=out/'saved.png')
        clips=client.get(BASE+'/api/clips').json()['clips']
        assert len(clips)==2
        saved=next(x for x in clips if x['title']=='Final corner')
        assert saved['description']=='Last lap.'
        edit_url=BASE+'/api/clips/'+saved['id']+'/media'
        assert saved['videoId'] is None and client.get(edit_url).body()==cut.read_bytes()
        partial=client.get(edit_url,headers={'Range':'bytes=21-141'})
        assert partial.status==206 and partial.body()==cut.read_bytes()[21:142]
        assert client.get(edit_url,headers={'Range':'bytes=99999999-'}).status==416
        assert client.get(edit_url,headers=auth).status==401
        page.goto(BASE+'/apps/')
        page.get_by_text('Final corner',exact=True).first.wait_for()
        page.wait_for_timeout(450)
        page.screenshot(path=out/'both.png')
        page.locator('[data-clip-key^="library/"]').click()
        page.wait_for_function('document.querySelector("[role=dialog] video")?.currentTime > 0')
        page.screenshot(path=out/'edited.png')
        page.keyboard.press('Escape')
        page.set_viewport_size({'width':390,'height':844})
        page.wait_for_timeout(400)
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.screenshot(path=out/'phone.png')
        with fixture_server(source,os.environ['YOUTUBE_IMPORT_SECRET'],('127.0.0.1',9394)) as service:
            page.goto(BASE+'/apps/?edit=youtube')
            page.get_by_label('Video link').fill('https://youtu.be/'+VIDEO)
            page.get_by_role('checkbox').check()
            page.screenshot(path=out/'import.png')
            page.get_by_role('button',name='Get verification code').click()
            proof=page.locator('code').inner_text()
            assert proof.startswith('better-clips:')
            edit_href=page.get_by_role('link',name='Verify and open editor').get_attribute('href')
            assert edit_href and edit_href.startswith('/apps/?edit=')
            import_id=edit_href.split('=',1)[1]
            # M1: re-requesting the same video keeps its proof and row, so the
            # code already copied into the description still verifies.
            again=client.post(ROOT+'/import',data={'videoId':VIDEO,'permitted':True},headers=headers)
            assert again.ok and again.json()=={'id':import_id,'proof':proof}
            page.screenshot(path=out/'proof.png')
            command=service.command
            calls=[]
            def prepare(video,code):
                calls.append((video,code))
                return command(video,code)
            service.command=prepare
            page.get_by_role('link',name='Verify and open editor').click()
            page.get_by_text('4.00 s selected').wait_for(timeout=30000)
            assert calls==[(VIDEO,proof)]
        # M2: at the 30-row cap, an existing video is refreshed, a new one 429s.
        for i in range(29):
            assert client.post(ROOT+'/import',data={'videoId':f'Fill{i:07d}','permitted':True},headers=headers).ok
        existing=client.post(ROOT+'/import',data={'videoId':VIDEO,'permitted':True},headers=headers)
        assert existing.ok and existing.json()=={'id':import_id,'proof':proof}
        assert client.post(ROOT+'/import',data={'videoId':'Extra000000','permitted':True},headers=headers).status==429
        page.set_viewport_size({'width':1366,'height':820})
        check_quick_edit(page,source,out)
        assert len(client.get(BASE+'/api/clips').json()['clips'])==2
        item=BASE+'/api/clips/'+clip
        assert client.delete(item,headers={**headers,'Origin':'https://other.invalid'}).status==403
        assert client.delete(item,headers={**headers,'X-Clips-Account':'changed'}).status==409
        assert client.patch(item,data={'title':'First lap'},headers=headers).ok
        assert client.get(item).json()['title']=='First lap'
        assert client.post(ROOT+'/obs/unpair',headers=auth).ok
        assert client.get(ROOT+'/obs/status',headers=auth).status==401
        google.subject='other'
        other=browser.new_context().request
        assert other.get(ROOT+'/connect?purpose=login').ok
        assert other.get(item).status==404 and other.get(edit_url).status==404
        assert other.post(ROOT+'/import/'+clip,headers={**headers,'X-Clips-Account':'google:other'}).status==404
        assert other.get(BASE+'/api/clips').json()['clips']==[]
        assert client.delete(item,headers=headers).ok
        assert client.get(item).status==404 and client.get(edit_url).ok
        assert client.delete(BASE+'/api/clips/'+saved['id'],headers=headers).ok
        assert client.get(edit_url).status==404
        assert google.calls==upload_calls+['/token',UPLOAD,'/token']+login_calls
        check_edit_upload_cancel(client,headers)
        check_edit_upload_renew(client,headers)
        check_edit_upload_race(client,headers)
        check_edit_upload_cleanup(client,headers)
        assert not external,external
        browser.close()


if __name__=='__main__':
    exercise()
