"""One approved import, run in a disposable directory and process group."""

import json
from pathlib import Path
import re
import resource
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
PROOF = re.compile(r"better-clips:[0-9a-f]{32}")
CHANNEL_ID = re.compile(r"UC[A-Za-z0-9_-]{22}")
MAX_BYTES = 512 * 1024 * 1024
OUTPUT = Path("clip.mp4")
# Child exit codes. Never pass diagnostics, signed media URLs or metadata back.
TOO_LARGE = 13
UNAVAILABLE = 22


def youtube(ydl, video_id, proof_or_channel):
    from yt_dlp.extractor.youtube import YoutubeIE

    ydl.add_info_extractor(YoutubeIE())
    # Inspect the single result before yt-dlp follows redirects or playlists.
    info = ydl.extract_info(
        f"https://www.youtube.com/watch?v={video_id}", process=False, download=False
    )
    channel_id = info.get("channel_id")
    if (
        info.get("_type", "video") != "video"
        or info.get("id") != video_id
        or not isinstance(channel_id, str) or not CHANNEL_ID.fullmatch(channel_id)
        or info.get("availability") not in ("public", "unlisted")
        or info.get("age_limit", 0) != 0
        or info.get("live_status") not in ("not_live", "was_live")
        or info.get("is_live")
        or info.get("has_drm")
    ):
        sys.exit(UNAVAILABLE)
    # The two validated formats are disjoint. Never fall back on a channel mismatch.
    if CHANNEL_ID.fullmatch(proof_or_channel):
        if channel_id != proof_or_channel:
            sys.exit(UNAVAILABLE)
    else:
        description = info.get("description")
        if (
            not isinstance(description, str)
            or proof_or_channel not in description.replace("\r\n", "\n").split("\n")
        ):
            sys.exit(UNAVAILABLE)
    # No playlists, manifests, fragments or external downloaders.
    direct = []
    for fmt in info.get("formats", []):
        url = urlsplit(fmt["url"])
        if (
            url.scheme == "https" and (url.hostname or "").endswith(".googlevideo.com")
            and fmt.get("protocol", "https") == "https" and not fmt.get("has_drm")
        ):
            direct.append(fmt)
    if not direct or (has_audio(info["formats"]) and not has_audio(direct)):
        sys.exit(UNAVAILABLE)
    info["formats"] = direct
    return info


def has_audio(formats):
    return any(f.get("acodec") not in (None, "none") for f in formats)


def downloader(progress_hooks):
    # Import only in the child so the server can report missing dependencies.
    from yt_dlp import YoutubeDL

    options = {
        "proxy": "", "geo_bypass": False, "cachedir": False,
        # Resolve Node from the same PATH as FFmpeg, not Python's scripts directory.
        "js_runtimes": {"node": {"path": "node"}}, "socket_timeout": 10, "retries": 1,
        "quiet": True, "noplaylist": True, "check_formats": False,
        "format_sort": ["vcodec:h264", "acodec:aac"],
        "format": "bv+ba/b/bv", "progress_hooks": progress_hooks,
    }
    return YoutubeDL(options, auto_init=False)


def check_runtime():
    from yt_dlp.extractor.youtube import YoutubeIE
    from yt_dlp_ejs.yt import solver

    with downloader([]) as ydl:
        ydl.add_info_extractor(YoutubeIE())
        # Use the pinned yt-dlp's own Node detection and minimum version.
        node = ydl._js_runtimes["node"].info
        if not node or not node.supported or not solver.core() or not solver.lib():
            sys.exit(1)
    with tempfile.TemporaryDirectory() as directory:
        sample = Path(directory) / OUTPUT
        subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=s=16x16:d=0.04",
            "-f", "lavfi", "-i", "anullsrc=d=0.04", "-c:v", "libx264", "-threads", "1",
            "-c:a", "aac", "-movflags", "+faststart", sample,
        ], check=True)
        subprocess.run(["ffprobe", "-v", "error", sample], check=True)


def fetch(video_id, proof_or_channel):
    used = 0

    def limit(progress):
        if used + (progress.get("total_bytes") or progress["downloaded_bytes"]) > MAX_BYTES:
            sys.exit(TOO_LARGE)

    with downloader([limit]) as ydl:
        info = youtube(ydl, video_id, proof_or_channel)
        selected = ydl.process_video_result(info, download=False)
        tracks = selected.get("requested_formats") or [selected]
        if has_audio(info["formats"]) and not has_audio(tracks):
            sys.exit(UNAVAILABLE)
        if sum(t.get("filesize") or 0 for t in tracks) > MAX_BYTES:
            sys.exit(TOO_LARGE)
        # Download one muxed file or two separate tracks. Merge only once,
        # under the same file-size limit, with no intermediate merged copy.
        for index, track in enumerate(tracks):
            path = Path(f"track{index}")
            ok, _ = ydl.dl(str(path), track)
            if not ok:
                sys.exit(UNAVAILABLE)
            used += path.stat().st_size
            if used > MAX_BYTES:
                sys.exit(TOO_LARGE)
        return len(tracks), has_audio(tracks)


def convert(count, audio):
    args = ["ffmpeg", "-nostdin", "-v", "error", "-xerror"]
    codecs = {}
    for index in range(count):
        source = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
                  "-i", f"track{index}"]
        streams = subprocess.check_output([
            "ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name",
            "-of", "json", *source,
        ])
        for stream in json.loads(streams)["streams"]:
            codecs.setdefault(stream["codec_type"], stream["codec_name"])
        args.extend(source)
    args.extend([
        "-map", "0:v:0", "-map", f"{count - 1}:a:0" + ("" if audio else "?"),
        "-map_metadata", "-1", "-map_chapters", "-1", "-abort_on", "empty_output_stream",
    ])
    if codecs.get("video") == "h264":
        args.extend(["-c:v", "copy"])
    else:
        args.extend(["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-threads", "2"])
    args.extend(["-c:a", "copy" if codecs.get("audio") == "aac" else "aac"])
    subprocess.run([*args, "-movflags", "+faststart", OUTPUT], check=True)


def main(video_id, proof_or_channel):
    from yt_dlp.utils import DownloadError, ExtractorError

    if not VIDEO_ID.fullmatch(video_id) or not (
        PROOF.fullmatch(proof_or_channel) or CHANNEL_ID.fullmatch(proof_or_channel)
    ):
        sys.exit(UNAVAILABLE)
    # The extra byte distinguishes a write hitting the cap from an exact fit.
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_BYTES + 1, MAX_BYTES + 1))
    try:
        convert(*fetch(video_id, proof_or_channel))
    except (DownloadError, ExtractorError, subprocess.CalledProcessError, OSError):
        if any(f.is_file() and f.stat().st_size > MAX_BYTES for f in Path.cwd().iterdir()):
            sys.exit(TOO_LARGE)
        sys.exit(UNAVAILABLE)


if __name__ == "__main__":
    if sys.argv[1:] == ["--ready"]:
        check_runtime()
    else:
        main(*sys.argv[1:])
