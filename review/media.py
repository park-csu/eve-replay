import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

from .config import ROOT, WINDOWS


def command(binary, *args, timeout=90):
    prefix = []
    flags = 0
    if WINDOWS:
        flags = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS
        local = Path(os.environ.get("EVE_FFMPEG_BIN", ROOT / "tools")) / f"{binary}.exe"
        executable = local if local.is_file() else shutil.which(binary)
        if not executable:
            raise FileNotFoundError(
                f"{binary}.exe 파일을 PATH 또는 tools 폴더에서 찾을 수 없습니다."
            )
    else:
        executable = binary
        prefix = ["nice", "-n", "15"]
        if shutil.which("ionice"):
            prefix += ["ionice", "-c", "3"]
    cmd = [*prefix, executable, "-v", "error", *args]
    result = subprocess.run(
        cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, creationflags=flags
    )
    if result.returncode:
        raise RuntimeError(
            f"{binary} {result.returncode}: {result.stderr.decode(errors='replace')[-350:]}"
        )
    return result.stdout


def probe(path):
    return json.loads(
        command(
            "ffprobe",
            "-of",
            "json",
            "-show_entries",
            "format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration:stream_tags=DURATION",
            path,
        )
    )


def duration_ms(info):
    video = next(s for s in info["streams"] if s["codec_type"] == "video")
    tag = video.get("tags", {}).get("DURATION")
    if tag:
        h, m, s = tag.split(":")
        return round((int(h) * 3600 + int(m) * 60 + float(s)) * 1000)
    return round(float(video.get("duration") or info["format"]["duration"]) * 1000)


@dataclass(frozen=True)
class Media:
    duration: int
    replay: int | None
    fps: float
    width: int
    height: int
    tracks: int
    codec: str


def inspect(path, main):
    info = probe(path)
    duration = duration_ms(info)
    video = next(s for s in info["streams"] if s["codec_type"] == "video")
    audio = [s for s in info["streams"] if s["codec_type"] == "audio"]
    if duration <= 0:
        raise ValueError("완료되지 않은 녹화")
    rate = video.get("avg_frame_rate")
    fps = float(Fraction(video["r_frame_rate"] if rate in (None, "0/0") else rate))
    replay = None
    if main and main.is_file() and not main.is_symlink():
        difference = duration - duration_ms(probe(main))
        if 0 <= difference < duration:
            replay = difference
    return Media(
        duration,
        replay,
        fps,
        video["width"],
        video["height"],
        len(audio),
        video["codec_name"],
    )


def identity(path: Path):
    st = path.stat(follow_symlinks=False)
    return hashlib.sha256(
        f"v1:{path}:{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}".encode()
    ).hexdigest()[:32]


def render(path, key, cache, media, preview):
    output = cache / key
    output.mkdir(mode=0o700, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache, prefix=".work-") as work:
        temp = Path(work)
        if not (output / "video.mp4").exists() or (
            media.tracks >= 2 and not (output / "mic.m4a").exists()
        ):
            args = [
                "-nostdin",
                "-n",
                "-copyts",
                "-i",
                path,
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                temp / "video.mp4",
            ]
            if media.tracks >= 2:
                args += ["-map", "0:a:1", "-c", "copy", "-movflags", "+faststart", temp / "mic.m4a"]
            command("ffmpeg", *args, timeout=1800)
        if not (output / "thumb.jpg").exists():
            command(
                "ffmpeg",
                "-nostdin",
                "-n",
                "-ss",
                f"{preview / 1000:.3f}",
                "-threads",
                "2",
                "-i",
                path,
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-an",
                "-vf",
                "scale=512:-2",
                "-threads",
                "1",
                "-q:v",
                "3",
                temp / "thumb.jpg",
            )
            if not (temp / "thumb.jpg").is_file():
                raise RuntimeError("썸네일 생성 실패")
        for f in temp.iterdir():
            os.replace(f, output / f.name)
