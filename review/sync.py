"""OBS local timestamps, UTC wall-clock discontinuities and the media time axis."""

import os
import re
import subprocess
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path, PureWindowsPath

from .config import WINDOWS

DATE = re.compile(r"^(\d{4}-\d\d-\d\d)[_ ](\d\d)-(\d\d)-(\d\d)")
OBS_LINE = re.compile(r"^(\d\d:\d\d:\d\d\.\d{3}): (.*)")
WRITE = re.compile(r"Writing file '(.+)'\.\.\.")
CLOSE = re.compile(r"Output of file '(.+)' stopped")


def local_stamp(name: str) -> int | None:
    match = DATE.match(name)
    if not match:
        return None
    try:
        return int(
            datetime.fromisoformat(match[1] + "T" + ":".join(match.groups()[1:])).timestamp() * 1000
        )
    except ValueError:
        return None


@dataclass
class Recording:
    start: int
    stop: int | None = None
    closed: int | None = None


def parse_obs(path: Path) -> tuple[dict[str, Recording], bool]:
    """Only recording metadata. In particular, no WebSocket config or OBS scene secrets."""
    captures = {}
    day = date.fromisoformat(path.name[:10])
    current = None
    previous = None
    recording = False
    with path.open(encoding="utf-8-sig", errors="replace") as f:
        for line in f:
            match = OBS_LINE.match(line)
            if not match:
                continue
            tod = time.fromisoformat(match[1])
            if previous and previous.hour - tod.hour > 12:
                day += timedelta(days=1)
            previous = tod
            text = match[2]
            if "==== Recording Start" in text:
                recording = True
            elif m := WRITE.search(text):
                current = PureWindowsPath(m[1]).name
                captures[current] = Recording(round(datetime.combine(day, tod).timestamp() * 1000))
                recording = True
            elif current and (
                "[obs-fightrecorder] Stopping fight recording." in text
                or "obs-fightrecorder stopped recording" in text
            ):
                captures[current].stop = round(datetime.combine(day, tod).timestamp() * 1000)
            elif m := CLOSE.search(text):
                if entry := captures.get(PureWindowsPath(m[1]).name):
                    entry.closed = round(datetime.combine(day, tod).timestamp() * 1000)
                current = None
                recording = False
            elif "==== Recording Stop" in text or "==== Shutting down" in text:
                current = None
                recording = False
    return captures, recording


class ObsLogs:
    def __init__(self, folder):
        self.folder = folder
        self.cache = {}

    def read(self):
        results = {}
        active = False
        paths = sorted(self.folder.glob("????-??-??*.txt"))
        for file in paths:
            if file.is_symlink() or not file.is_file():
                continue
            try:
                stat = file.stat()
                stamp = (stat.st_size, stat.st_mtime_ns)
                if file not in self.cache or self.cache[file][0] != stamp:
                    self.cache[file] = (stamp, *parse_obs(file))
                _, parsed, active = self.cache[file]
                results.update(parsed)
            except (OSError, ValueError):
                continue
        for expired in self.cache.keys() - set(paths):
            del self.cache[expired]
        # A process that crashed can leave an open-ended final log.
        if active:
            active = obs_running()
        return results, active


def obs_running():
    if not WINDOWS:
        return any(is_obs(p) for p in Path("/proc").glob("[0-9]*/comm"))
    try:
        tasklist = Path(os.environ["SystemRoot"]) / "System32/tasklist.exe"
        output = subprocess.check_output(
            [tasklist, "/FI", "IMAGENAME eq obs64.exe", "/FO", "CSV", "/NH"],
            creationflags=subprocess.CREATE_NO_WINDOW,
            timeout=4,
        )
        return b'"obs64.exe"' in output.lower()
    except (OSError, KeyError, subprocess.SubprocessError):
        # A busy recorder takes priority if we cannot inspect the process list.
        return True


def is_obs(path):
    try:
        return path.read_text().strip() == "obs"
    except OSError:
        return False


@dataclass(frozen=True)
class Timeline:
    start: int
    end: int
    gaps: tuple[tuple[int, int], ...] = ()

    @classmethod
    def ending(cls, end, duration, gaps=()):
        """Backtrack *media* duration. Suspend gaps have wall time but no video."""
        start = end - duration
        used = []
        for lo, hi in sorted(gaps, reverse=True):
            if start <= hi <= end and hi > lo:
                start -= hi - lo
                used.append((lo, hi))
        return cls(start, end, tuple(reversed(used)))

    def relative(self, utc):
        passed = 0
        for lo, hi in self.gaps:
            if lo <= utc < hi:
                return None
            if hi <= utc:
                passed += hi - lo
        return utc - self.start - passed

    def absolute(self, ms):
        result = self.start + ms
        for lo, hi in self.gaps:
            if result >= lo:
                result += hi - lo
        return result

    def spans(self, start, end):
        left = max(start, self.start)
        right = min(end, self.end)
        delta = self.start
        for lo, hi in self.gaps:
            if left < min(lo, right):
                yield (left - delta, min(lo, right) - delta)
            left = max(left, hi)
            delta += hi - lo
        if left < right:
            yield left - delta, right - delta


def align(name, duration, prefix, logged, main_mtime, fight_mtime, gaps=()):
    """The encoder may start many seconds after Recording Start. The muxer
    closes late as well. Prefer the stop request and work backwards from PTS.
    """
    trigger = logged.start if logged else local_stamp(name)
    if logged and logged.stop:
        end, method = logged.stop, "obs-stop"
    elif logged and logged.closed:
        end, method = logged.closed, "obs-close"
    elif main_mtime and (not trigger or abs(main_mtime - trigger - duration) < 120_000):
        end, method = main_mtime, "main-mtime"
    elif trigger:
        end, method = trigger + duration - (prefix or 0), "filename"
    else:
        end, method = fight_mtime, "fight-mtime"
    axis = Timeline.ending(end, duration, gaps)
    wait = None
    if trigger and prefix is not None:
        wait = axis.absolute(prefix) - trigger
    return axis, method, trigger, wait
