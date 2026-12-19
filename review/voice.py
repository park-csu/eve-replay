"""Loopback bridge state. No Discord credentials, packets or audio data."""

import re
import time
from dataclasses import dataclass

ID = re.compile(r"^[0-9]{5,22}$")
JOIN_MS = 350
TIMEOUT_MS = 12500
ERRORS = {
    "no-shelter": "Shelter를 불러오지 못했습니다.",
    "stores": "Discord Flux Store를 기다리고 있습니다.",
    "shape": "지원하지 않는 SPEAKING 이벤트입니다.",
    "state": "음성 채널 상태를 확인할 수 없습니다.",
}


def now_ms():
    return time.time_ns() // 1_000_000


@dataclass(frozen=True)
class Segment:
    user: str
    name: str
    channel: str
    me: bool
    start: int
    end: int


class Voice:
    def __init__(self, storage):
        self.storage = storage
        with storage.session() as db:
            self.allowed = {
                row["channel"]: row["since"] for row in db.execute("SELECT * FROM consent")
            }
        self.set_replay_seconds(storage.cfg.replay_seconds)
        self.pin = None
        self.merge_deadline = 0
        self.pending = []
        self.open = {}
        self.recent = {}
        self.channel = None
        self.last = None
        self.link = None
        self.error = None
        self.ready = False
        self.event_count = 0

    def set_replay_seconds(self, seconds):
        self.keep_ms = max(120_000, (seconds + 70) * 1000)

    def status(self):
        return {
            "connected": self.link is not None,
            "ready": self.ready,
            "error": self.error,
            "channel": self.channel,
            "allowed": sorted(self.allowed),
            "count": len(self.open),
            "event_count": self.event_count,
        }

    def consent(self, channel, enable, utc):
        if not isinstance(channel, str) or not ID.fullmatch(channel):
            raise ValueError("Discord 음성 채널 ID가 올바르지 않습니다.")
        with self.storage.session() as db:
            if enable:
                db.execute("INSERT OR IGNORE INTO consent VALUES(?,?)", (channel, utc))
            else:
                db.execute("DELETE FROM consent WHERE channel=?", (channel,))
        if enable:
            self.allowed.setdefault(channel, utc)
        else:
            self.allowed.pop(channel, None)
            if self.channel == channel:
                self.open.clear()
            self.pending = [s for s in self.pending if s.channel != channel]
            self.recent = {u: s for u, s in self.recent.items() if s.channel != channel}

    def close(self, user, at):
        s = self.open.pop(user)
        if at > s.start:
            finished = Segment(user, s.name, s.channel, s.me, s.start, at)
            self.pending.append(finished)
            self.recent[user] = finished

    def close_all(self, at):
        for user in list(self.open):
            self.close(user, at)
        self.recent.clear()

    def disconnect(self, at, error=None):
        self.close_all(min(at, self.last + 1000) if self.last else at)
        self.channel = None
        self.last = None
        self.ready = False
        self.link = None
        self.error = error or self.error

    def snapshot(self, message, received):
        channel = message.get("channel")
        speakers = message.get("speakers", [])
        at = message.get("at")
        if (
            type(at) is not int
            or not isinstance(speakers, list)
            or len(speakers) > 512
            or (channel is not None and (not isinstance(channel, str) or not ID.fullmatch(channel)))
        ):
            raise ValueError("잘못된 플러그인 메시지")
        if abs(received - at) > 3000:
            self.close_all(self.last or received)
            raise ValueError("플러그인과 서버 시각이 다릅니다.")
        at = min(at, received)
        if self.last and (at < self.last - 500 or at - self.last > TIMEOUT_MS):
            self.close_all(self.last)
        elif self.last:
            at = max(at, self.last)
        if channel != self.channel:
            self.close_all(at)
        self.last = at
        self.channel = channel
        self.error = ERRORS.get(message.get("error"))
        self.ready = message.get("ready") is True and not self.error
        count = message.get("events", 0)
        if type(count) is int:
            self.event_count = count
        if not self.ready or channel not in self.allowed or at < self.allowed[channel]:
            self.close_all(at)
            return
        current = {}
        for item in speakers:
            if not isinstance(item, dict):
                raise ValueError("잘못된 발화자 항목")
            user, name = item.get("id"), item.get("name")
            if (
                not isinstance(user, str)
                or not ID.fullmatch(user)
                or not isinstance(name, str)
                or not name.strip()
                or len(name) > 128
            ):
                raise ValueError("발화자 ID 또는 닉네임 오류")
            current[user] = (name, item.get("self") is True)
        for user, s in list(self.open.items()):
            if current.get(user) != (s.name, s.me):
                self.close(user, at)
        if message.get("boundary") is True:
            self.recent.clear()
        for user, (name, me) in current.items():
            if user in self.open:
                continue
            start = at
            prev = self.recent.pop(user, None)
            if (
                prev
                and 0 <= at - prev.end <= JOIN_MS
                and (prev.name, prev.me, prev.channel) == (name, me, channel)
            ):
                self.pending.remove(prev)
                start = prev.start
            self.open[user] = Segment(user, name, channel, me, start, at)

    def expire(self, at, recording=False, published=False):
        # OBS can close the main output several scans before Fight Recorder
        # publishes its merge. Do not lose the beginning of a long fight in
        # that gap. A failed import must never keep unrelated speech forever.
        if recording:
            if self.pin is None:
                self.pin = at - self.keep_ms
            self.merge_deadline = at + 120_000
        elif published or at >= self.merge_deadline:
            self.pin = None
        cutoff = self.pin if self.pin is not None else at - self.keep_ms
        self.pending = [s for s in self.pending if s.end > cutoff]
        self.recent = {
            u: s for u, s in self.recent.items() if at - s.end <= JOIN_MS and s.end > cutoff
        }
        for user, s in list(self.open.items()):
            if s.start < cutoff:
                self.open[user] = Segment(user, s.name, s.channel, s.me, cutoff, at)

    def matching(self, timeline, now):
        # Snapshot a speaking interval spanning the end of a fight, without
        # closing it for a possible adjacent recording.
        active = [
            Segment(s.user, s.name, s.channel, s.me, s.start, now) for s in self.open.values()
        ]
        return [
            s for s in self.pending + active if s.start < timeline.end and s.end > timeline.start
        ]
