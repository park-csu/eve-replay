import asyncio
import contextlib
import json
import logging
import secrets
import time
from collections import deque

from aiohttp import web

from .access import Access
from .config import ROOT, WINDOWS
from .index import Indexer
from .storage import Storage, fetch
from .voice import TIMEOUT_MS, Voice, now_ms

logger = logging.getLogger(__name__)
DIST = ROOT / "web/dist"


def bridge_key(cfg):
    path = cfg.state / "bridge.key"
    if not path.exists():
        with path.open("x", encoding="ascii") as f:
            if not WINDOWS:
                path.chmod(0o600)
            f.write(secrets.token_urlsafe(32))
    return path.read_text(encoding="ascii").strip()


async def body(request, allowed):
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType()
    data = await request.json()
    if not isinstance(data, dict) or not data or set(data) - set(allowed):
        raise ValueError("지원하지 않는 입력입니다.")
    if "note" in data and (not isinstance(data["note"], str) or len(data["note"]) > 8000):
        raise ValueError("메모는 8,000자까지 저장할 수 있습니다.")
    if "favorite" in data and type(data["favorite"]) is not bool:
        raise ValueError("즐겨찾기 값을 확인하세요.")
    if "offset" in data and (type(data["offset"]) is not int or abs(data["offset"]) > 300_000):
        raise ValueError("보정값은 ±300초 이내로 설정하세요.")
    return data


def headers(request, response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    )
    if request.path.startswith(("/api/", "/bridge")) or request.path == "/":
        response.headers.setdefault("Cache-Control", "private, no-store")
    else:
        response.headers.setdefault("Cache-Control", "private, max-age=31536000, immutable")


class Dashboard:
    def __init__(self, cfg):
        self.cfg = cfg
        self.store = Storage(cfg)
        self.index = Indexer(self.store)
        self.voice = Voice(self.store)
        self.access = Access(cfg)
        self.key = bridge_key(cfg)
        self.revision = 0
        self.changed = asyncio.Event()
        self.shutdown = asyncio.Event()
        self.last_scan = None
        self.recent_errors = deque(maxlen=3)
        self.clock_notice = False
        self.scanning = False

    def status(self):
        return {
            "plugin": self.voice.status(),
            "revision": self.revision,
            "recording": self.index.recording,
            "activity": self.index.working,
            "scan": self.last_scan,
            "clock_notice": self.clock_notice,
            "errors": list(self.index.errors.values()) + list(self.recent_errors),
            "tail": self.access.url,
            "tail_error": self.access.error,
        }

    @web.middleware
    async def guard(self, request, handler):
        await self.access.check(request)
        try:
            return await handler(request)
        except (ValueError, TypeError) as err:
            return web.json_response({"error": str(err)}, status=400)
        except KeyError:
            return web.json_response({"error": "기록을 찾을 수 없습니다."}, status=404)

    async def bridge(self, request):
        data = await request.json()
        if not isinstance(data, dict):
            raise web.HTTPBadRequest()
        key = data.get("key")
        session = data.get("session")
        if (
            not isinstance(key, str)
            or not key.isascii()
            or not self.key
            or not secrets.compare_digest(key, self.key)
            or not isinstance(session, str)
            or not 8 <= len(session) <= 64
        ):
            raise web.HTTPForbidden()
        v = self.voice
        at = now_ms()
        if data.get("bye"):
            if v.link == session:
                v.disconnect(at)
        else:
            if v.link is not None and v.link != session:
                v.disconnect(at)
            try:
                v.snapshot(data, at)
            except (ValueError, TypeError):
                v.disconnect(at, "잘못된 플러그인 상태 또는 시간 차이")
                raise web.HTTPBadRequest() from None
            v.link = session
        return web.json_response(
            {"allowed": v.channel if v.channel in v.allowed else None},
            headers={"Access-Control-Allow-Origin": "https://discord.com", "Vary": "Origin"},
        )

    async def consent(self, request):
        self.voice.consent(request.match_info["channel"], request.method == "PUT", now_ms())
        return web.json_response(self.status())

    async def library(self, request):
        return web.json_response(await asyncio.to_thread(self.store.library))

    async def detail(self, request):
        fid = int(request.match_info["fid"])
        if request.method == "PATCH":
            fields = await body(request, ["favorite", "note", "offset"])
            await asyncio.to_thread(self.store.update, fid, fields)
            self.revision += 1
            return web.json_response({"ok": True})
        return web.json_response(await asyncio.to_thread(self.store.detail, fid))

    async def bookmark(self, request):
        fid = int(request.match_info["fid"])
        bid = int(request.match_info["bid"]) if "bid" in request.match_info else None
        data = None if request.method == "DELETE" else await body(request, ["ms", "note"])
        result = await asyncio.to_thread(self.store.bookmark, fid, bid, data)
        self.revision += 1
        return web.json_response(result)

    async def file(self, request):
        with self.store.session() as db:
            f = fetch(db, int(request.match_info["fid"]))
        file = request.match_info["file"]
        if file not in ("video.mp4", "mic.m4a", "thumb.jpg"):
            raise web.HTTPNotFound()
        if request.query.get("v") and request.query["v"] != f["media_key"]:
            raise web.HTTPNotFound()
        path = self.cfg.cache / f["media_key"] / file
        if (
            not path.is_file()
            or path.is_symlink()
            or not path.resolve().is_relative_to(self.cfg.cache)
        ):
            raise web.HTTPNotFound()
        response = web.FileResponse(path)
        if file == "mic.m4a":
            response.content_type = "audio/mp4"
        if "v" in request.query:
            response.headers["Cache-Control"] = "private, max-age=604800, immutable"
        return response

    async def landing(self, request):
        return web.FileResponse(DIST / "index.html")

    async def status_stream(self, request):
        response = web.StreamResponse(
            headers={
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-store",
                "X-Accel-Buffering": "no",
            }
        )
        await response.prepare(request)
        last = None
        try:
            for tick in range(1800):
                if self.shutdown.is_set() or request.transport is None:
                    break
                if tick and tick % 20 == 0:
                    await self.access.check(request)
                data = json.dumps(self.status(), ensure_ascii=False)
                if last != data:
                    await response.write(f"data: {data}\n\n".encode())
                    last = data
                elif tick % 15 == 0:
                    await response.write(b": heartbeat\n\n")
                await asyncio.sleep(1)
        except (ConnectionError, web.HTTPException):
            pass
        return response

    async def status_json(self, request):
        return web.json_response(self.status())

    async def discover(self, request):
        self.changed.set()
        return web.json_response({"ok": True}, status=202)

    async def watch(self):
        while not self.shutdown.is_set():
            force = self.changed.is_set()
            self.changed.clear()
            self.scanning = True
            published = False
            try:
                imported, changes = await asyncio.to_thread(self.index.scan, force)
                for fid, timeline in imported:
                    matches = self.voice.matching(timeline, now_ms())
                    if matches:
                        await asyncio.to_thread(self.store.save_speech, fid, matches)
                published = bool(imported)
                if imported or changes:
                    self.revision += 1
                self.last_scan = now_ms()
                self.recent_errors.clear()
            except Exception:
                logger.exception("Catalog refresh failed")
                self.recent_errors.append("파일 색인 오류입니다. 서비스 로그를 확인하세요.")
            finally:
                self.scanning = False
                self.voice.set_replay_seconds(self.index.cfg.replay_seconds)
                self.voice.expire(now_ms(), self.index.recording, published)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.changed.wait(), timeout=4)

    async def monitor_clock(self):
        wall = now_ms()
        mono = time.monotonic_ns() // 1_000_000
        while not self.shutdown.is_set():
            await asyncio.sleep(2)
            stamp = now_ms()
            ts = time.monotonic_ns() // 1_000_000
            predicted = wall + (ts - mono)
            if abs(stamp - predicted) > 1500:
                self.clock_notice = True
                if stamp > predicted:
                    with self.store.session() as db:
                        db.execute(
                            "INSERT OR IGNORE INTO clock_gaps VALUES(?,?)", (predicted, stamp)
                        )
                self.voice.disconnect(wall, "시스템 시각이 변경되어 다시 연결 중입니다.")
                self.changed.set()
            if self.voice.last and stamp - self.voice.last > TIMEOUT_MS:
                self.voice.disconnect(stamp, "Legcord 응답 시간 초과")
            wall, mono = stamp, ts

    async def stop(self, app):
        self.shutdown.set()
        self.changed.set()

    async def tasks(self, app):
        workers = [asyncio.create_task(func()) for func in (self.watch, self.monitor_clock)]
        yield
        for task in workers:
            task.cancel()
        await asyncio.gather(*workers, return_exceptions=True)

    def app(self, watch=True):
        app = web.Application(middlewares=[self.guard], client_max_size=65536)

        async def prepare(req, res):
            headers(req, res)

        app.on_response_prepare.append(prepare)
        app.on_shutdown.append(self.stop)
        if watch:
            app.cleanup_ctx.append(self.tasks)
        base = r"/api/fights/{fid:\d+}"
        app.add_routes(
            [
                web.get("/", self.landing),
                web.post("/bridge", self.bridge),
                web.get("/api/status", self.status_json),
                web.get("/api/stream", self.status_stream),
                web.post("/api/scan", self.discover),
                web.put("/api/consent/{channel}", self.consent),
                web.delete("/api/consent/{channel}", self.consent),
                web.get("/api/fights", self.library),
                web.get(base, self.detail),
                web.patch(base, self.detail),
                web.post(base + "/bookmarks", self.bookmark),
                web.patch(base + r"/bookmarks/{bid:\d+}", self.bookmark),
                web.delete(base + r"/bookmarks/{bid:\d+}", self.bookmark),
                web.get(base + "/media/{file}", self.file),
            ]
        )
        if (DIST / "assets").is_dir():
            app.router.add_static("/assets/", DIST / "assets", show_index=False)
        return app
