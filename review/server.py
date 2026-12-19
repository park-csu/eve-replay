import asyncio
import contextlib
import json
import logging

from aiohttp import web

from .config import ROOT
from .index import Indexer
from .storage import Storage, fetch
from .voice import TIMEOUT_MS, Voice, now_ms

logger = logging.getLogger(__name__)
DIST = ROOT / "web/dist"


async def body(request, fields):
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType()
    data = await request.json()
    if not isinstance(data, dict) or not data or set(data) - set(fields):
        raise ValueError("지원하지 않는 입력입니다.")
    if "note" in data and (not isinstance(data["note"], str) or len(data["note"]) > 8000):
        raise ValueError("메모는 8,000자까지 저장할 수 있습니다.")
    if "favorite" in data and type(data["favorite"]) is not bool:
        raise ValueError("즐겨찾기 값을 확인하세요.")
    if "offset" in data:
        offset = data["offset"]
        if type(offset) is not int or offset % 1000 or abs(offset) > 300_000:
            raise ValueError("오프셋은 ±300초 범위에서 1초 단위로 설정하세요.")
    return data


async def headers(request, response):
    if request.path.startswith(("/api/", "/bridge")) or request.path == "/":
        response.headers.setdefault("Cache-Control", "private, no-store")
    else:
        response.headers.setdefault("Cache-Control", "private, max-age=31536000, immutable")


class Dashboard:
    def __init__(self, cfg):
        self.cfg = cfg
        self.store = Storage(cfg)
        self.index = Indexer(self.store)
        self.voice = Voice(cfg.replay_seconds)
        self.revision = 0
        self.changed = asyncio.Event()
        self.shutdown = asyncio.Event()

    def status(self):
        return {
            "plugin": self.voice.status(),
            "revision": self.revision,
            "recording": self.index.recording,
            "activity": self.index.working,
            "errors": list(self.index.errors.values()),
        }

    @web.middleware
    async def handle_errors(self, request, handler):
        try:
            return await handler(request)
        except (ValueError, TypeError) as err:
            return web.json_response({"error": str(err)}, status=400)
        except KeyError:
            return web.json_response({"error": "기록을 찾을 수 없습니다."}, status=404)

    async def bridge(self, request):
        data = await request.json()
        if not isinstance(data, dict) or not isinstance(data.get("session"), str):
            raise web.HTTPBadRequest()
        session = data["session"]
        voice = self.voice
        at = now_ms()
        if data.get("bye"):
            if voice.link == session:
                voice.disconnect(at)
        else:
            if voice.link is not None and voice.link != session:
                voice.disconnect(at)
            voice.snapshot(data, at)
            voice.link = session
        return web.Response(headers={"Access-Control-Allow-Origin": "https://discord.com"})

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
        data = (
            None if request.method == "DELETE" else await body(request, ["ms", "note", "drawing"])
        )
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
        if not path.is_file():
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
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        last = None
        tick = 0
        try:
            while not self.shutdown.is_set() and request.transport is not None:
                data = json.dumps(self.status(), ensure_ascii=False)
                if last != data:
                    await response.write(f"data: {data}\n\n".encode())
                    last = data
                elif tick % 15 == 0:
                    await response.write(b": heartbeat\n\n")
                tick += 1
                await asyncio.sleep(1)
        except ConnectionError:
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
                self.index.errors.pop("scan", None)
            except Exception:
                logger.exception("Catalog refresh failed")
                self.index.errors["scan"] = "파일 색인 오류입니다. 서비스 로그를 확인하세요."
            finally:
                self.voice.set_replay_seconds(self.index.cfg.replay_seconds)
                self.voice.expire(now_ms(), self.index.recording, published)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.changed.wait(), timeout=4)

    async def watch_voice(self):
        while not self.shutdown.is_set():
            await asyncio.sleep(4)
            now = now_ms()
            if self.voice.last and now - self.voice.last > TIMEOUT_MS:
                self.voice.disconnect(now, "Legcord 응답 시간 초과")

    async def stop(self, app):
        self.shutdown.set()
        self.changed.set()

    async def tasks(self, app):
        workers = [asyncio.create_task(func()) for func in (self.watch, self.watch_voice)]
        yield
        for task in workers:
            task.cancel()
        await asyncio.gather(*workers, return_exceptions=True)

    def app(self, watch=True):
        app = web.Application(middlewares=[self.handle_errors])
        app.on_response_prepare.append(headers)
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
