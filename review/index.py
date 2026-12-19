"""Incremental inventory. Fight Recorder publishes by rename after its own validation."""

import configparser
import logging
import time
from dataclasses import astuple

from . import media
from .storage import fetch, index_logs, select_media_version, summarize
from .sync import ObsLogs, align

logger = logging.getLogger(__name__)


class Indexer:
    def __init__(self, storage):
        self.storage = storage
        self.cfg = storage.cfg
        self.obs = ObsLogs(self.cfg.obs_logs)
        self.errors = {}
        self.recording = False
        self.last_logs = None
        self.last_full = None
        self.working = None
        self.retry = {}
        self.seen = {}

    def scan(self, force=False):
        try:
            updated = self.cfg.refresh()
        except (OSError, ValueError, TypeError, configparser.Error):
            self.errors["config"] = "OBS 설정을 읽지 못했습니다. 마지막 설정으로 다시 시도합니다."
        else:
            self.errors.pop("config", None)
            if updated != self.cfg:
                if updated.obs_logs != self.cfg.obs_logs:
                    self.obs = ObsLogs(updated.obs_logs)
                self.cfg = updated
                self.retry.clear()
                self.seen.clear()
                self.errors.clear()
                force = True
        cfg = self.cfg
        recordings, self.recording = self.obs.read()
        now = time.monotonic()
        imported = []
        changes = 0
        if self.recording:
            return imported, changes
        if not cfg.logs.is_dir():
            self.errors["logs"] = "Gamelogs 폴더를 찾을 수 없습니다."
        if not cfg.recordings.is_dir():
            self.errors["files"] = "Fight 녹화 폴더를 찾을 수 없습니다."
            return imported, changes
        self.errors.pop("files", None)
        entries = {}
        for path in cfg.recordings.glob("Fight *"):
            if path.suffix.lower() != ".mkv" or path.is_symlink() or not path.is_file():
                continue
            entries[path.name] = path
        with self.storage.session() as db:
            catalog = {
                row["filename"]: row for row in db.execute("SELECT * FROM fights WHERE available=1")
            }
            full = force or self.last_full is None or now - self.last_full > 30
            if full:
                self.last_full = now
                with db:
                    for filename in catalog.keys() - entries.keys():
                        db.execute("UPDATE fights SET available=0 WHERE filename=?", (filename,))
                        changes += 1
            if cfg.logs.is_dir() and (
                full
                or self.last_logs is None
                or now - self.last_logs > 20
                or entries.keys() - catalog.keys()
            ):
                self.working = "Gamelogs"
                try:
                    changes += index_logs(db, cfg.logs)
                    self.last_logs = now
                    self.errors.pop("logs", None)
                finally:
                    self.working = None
            for name, path in sorted(entries.items()):
                prev = catalog.get(name)
                if not force and self.retry.get(name, 0) > now:
                    continue
                try:
                    key = media.identity(path)
                    if prev and prev["media_key"] != key:
                        # Do not show the old cached video if the replacement fails to import.
                        with db:
                            db.execute("UPDATE fights SET available=0 WHERE id=?", (prev["id"],))
                        changes += 1
                        prev = None
                    main_name = name.removeprefix("Fight ")
                    main = cfg.originals / main_name
                    main_key = (
                        media.identity(main) if main.is_file() and not main.is_symlink() else None
                    )
                    if prev and (prev["main_key"] == main_key or not main_key):
                        if not full or all(
                            (cfg.cache / key / f).is_file()
                            for f in ["video.mp4", "thumb.jpg"]
                            + (["mic.m4a"] if prev["tracks"] > 1 else [])
                        ):
                            continue
                    logged = recordings.get(main_name)
                    # Also support completed files copied into the folder by hand.
                    if (
                        not logged
                        and time.time() - path.stat().st_mtime < 3
                        and self.seen.get(name) != key
                    ):
                        self.seen[name] = key
                        continue
                    if self.obs.read()[1]:
                        self.recording = True
                        break
                    self.working = name
                    info = media.inspect(path, main)
                    gaps = [tuple(r) for r in db.execute("SELECT lo,hi FROM clock_gaps")]
                    timeline, method, trigger, wait = align(
                        main_name,
                        info.duration,
                        info.replay,
                        logged,
                        main.stat().st_mtime_ns // 1000000 if main_key else None,
                        path.stat().st_mtime_ns // 1000000,
                        gaps,
                    )
                    if self.obs.read()[1]:
                        self.recording = True
                        break
                    media.render(path, key, cfg.cache, info, min(info.duration // 3, 12000))
                    with db:
                        select_media_version(db, name, key)
                        fid = db.execute(
                            """INSERT INTO fights (
                            filename,media_key,main_key,duration,replay,verified,fps,width,height,
                            tracks,codec,start,end,method,trigger,wait) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                            ON CONFLICT(filename) DO UPDATE SET
                            media_key=excluded.media_key,main_key=excluded.main_key,duration=excluded.duration,
                            replay=excluded.replay,verified=excluded.verified,fps=excluded.fps,
                            width=excluded.width,height=excluded.height,tracks=excluded.tracks,
                            codec=excluded.codec,start=excluded.start,end=excluded.end,method=excluded.method,
                            trigger=excluded.trigger,wait=excluded.wait,available=1 RETURNING id""",
                            (
                                name,
                                key,
                                main_key,
                                *astuple(info),
                                timeline.start,
                                timeline.end,
                                method,
                                trigger,
                                wait,
                            ),
                        ).fetchone()[0]
                        db.execute("DELETE FROM fight_gaps WHERE fight=?", (fid,))
                        db.executemany(
                            "INSERT INTO fight_gaps VALUES (?,?,?)",
                            ((fid, lo, hi) for lo, hi in timeline.gaps),
                        )
                        summarize(db, fetch(db, fid))
                    self.errors.pop(name, None)
                    self.retry.pop(name, None)
                    self.seen.pop(name, None)
                    imported.append((fid, timeline))
                    logger.info("Indexed %s (%d ms, %d tracks)", name, info.duration, info.tracks)
                except Exception as err:
                    logger.exception("Index failed: %s", name)
                    self.errors[name] = f"{name} 처리 실패 ({type(err).__name__})"
                    self.retry[name] = now + 60
                finally:
                    self.working = None
        return imported, changes
