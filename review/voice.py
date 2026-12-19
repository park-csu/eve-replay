import time
from dataclasses import dataclass

JOIN_MS = 350
TIMEOUT_MS = 12500
ERRORS = {
    "no-shelter": "Shelter를 불러오지 못했습니다.",
    "stores": "Discord Flux Store를 기다리고 있습니다.",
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
    def __init__(self, replay_seconds):
        self.set_replay_seconds(replay_seconds)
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

    def set_replay_seconds(self, seconds):
        self.keep_ms = max(120_000, (seconds + 70) * 1000)

    def status(self):
        return {
            "connected": self.link is not None,
            "ready": self.ready,
            "error": self.error,
            "channel": self.channel,
            "count": len(self.open),
        }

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
        self.error = error

    def snapshot(self, message, received):
        channel = message.get("channel")
        speakers = message.get("speakers", [])
        at = message.get("at", received)
        if type(at) is not int or not isinstance(speakers, list):
            raise ValueError("잘못된 플러그인 메시지")
        if self.last and at - self.last > TIMEOUT_MS:
            self.close_all(self.last)
        if channel != self.channel:
            self.close_all(at)
        self.last = at
        self.channel = channel
        self.error = ERRORS.get(message.get("error"))
        self.ready = message.get("ready") is True and not self.error
        if not self.ready or not channel:
            self.close_all(at)
            return
        current = {}
        for item in speakers:
            user, name = item["id"], item["name"]
            if user and name:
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
        # Keep the start of the fight until OBS publishes the merged file.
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
        active = [
            Segment(s.user, s.name, s.channel, s.me, s.start, now) for s in self.open.values()
        ]
        return [
            s for s in self.pending + active if s.start < timeline.end and s.end > timeline.start
        ]
