"""One local SQLite catalog. Only speech intersecting a published fight reaches disk."""

import os
import sqlite3
from collections import Counter
from contextlib import contextmanager
from dataclasses import astuple, fields
from pathlib import Path

from .combat import Event, read_events
from .sync import Timeline

SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS fights (
  id INTEGER PRIMARY KEY, filename TEXT NOT NULL UNIQUE, media_key TEXT NOT NULL,
  main_key TEXT, duration INTEGER NOT NULL, replay INTEGER, verified INTEGER,
  fps REAL, width INTEGER, height INTEGER, tracks INTEGER, codec TEXT,
  start INTEGER NOT NULL, end INTEGER NOT NULL, method TEXT, trigger INTEGER, wait INTEGER,
  favorite INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
  offset INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS fight_time ON fights(start,end);
CREATE TABLE IF NOT EXISTS clock_gaps (lo INTEGER PRIMARY KEY, hi INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fight_gaps (
  fight INTEGER REFERENCES fights(id), lo INTEGER, hi INTEGER, PRIMARY KEY(fight,lo)
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, size INTEGER, modified INTEGER, inode INTEGER
);
CREATE TABLE IF NOT EXISTS inactive_logs (
  log INTEGER PRIMARY KEY REFERENCES logs(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, log INTEGER REFERENCES logs(id) ON DELETE CASCADE,
  utc INTEGER NOT NULL, observer TEXT, kind TEXT NOT NULL, text TEXT NOT NULL,
  amount INTEGER, source TEXT, target TEXT, source_ship TEXT, target_ship TEXT,
  module TEXT, hit TEXT, system TEXT
);
CREATE INDEX IF NOT EXISTS event_time ON events(utc);
CREATE INDEX IF NOT EXISTS event_source ON events(log,utc);
CREATE TABLE IF NOT EXISTS summaries (
  fight INTEGER PRIMARY KEY REFERENCES fights(id), dealt INTEGER, taken INTEGER,
  event_count INTEGER, first_ms INTEGER, last_ms INTEGER, system TEXT
);
CREATE TABLE IF NOT EXISTS people (
  fight INTEGER REFERENCES fights(id), name TEXT, listener INTEGER, PRIMARY KEY(fight,name)
);
CREATE TABLE IF NOT EXISTS consent (
  channel TEXT PRIMARY KEY, since INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS speech (
  id INTEGER PRIMARY KEY, fight INTEGER REFERENCES fights(id),
  user_id TEXT NOT NULL, nickname TEXT NOT NULL, channel TEXT NOT NULL, self INTEGER NOT NULL,
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, start_utc INTEGER, end_utc INTEGER,
  CHECK(end_ms>start_ms AND start_ms>=0), UNIQUE(fight, user_id, channel, start_ms)
);
CREATE INDEX IF NOT EXISTS speech_time ON speech(fight,start_ms);
CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY, fight INTEGER REFERENCES fights(id), ms INTEGER NOT NULL, note TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bookmark_time ON bookmarks(fight,ms);
"""
EVENT_COLS = ",".join(f.name for f in fields(Event))
EVENT_VALUES = ",".join("?" for _ in fields(Event))


class Storage:
    def __init__(self, cfg):
        self.cfg = cfg
        cfg.state.mkdir(parents=True, mode=0o700, exist_ok=True)
        cfg.cache.mkdir(mode=0o700, exist_ok=True)
        with self.session() as db:
            db.executescript(SCHEMA)
            if db.execute("PRAGMA user_version").fetchone()[0] == 0:
                # Reparse affected v0.1.0 logs when the originals are available.
                db.execute(
                    """UPDATE logs SET modified=NULL WHERE id IN (
                       SELECT log FROM events WHERE kind='other' AND text LIKE '% GJ energy %')"""
                )
                db.execute("PRAGMA user_version=1")

    @contextmanager
    def session(self):
        db = sqlite3.connect(self.cfg.database, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("PRAGMA synchronous=NORMAL")
            with db:
                yield db
        finally:
            db.close()

    def library(self):
        with self.session() as db:
            rows = db.execute("""
            SELECT f.*,s.dealt,s.taken,s.event_count,s.first_ms,s.last_ms,s.system,
            (SELECT COUNT(*) FROM speech WHERE fight=f.id) AS speech_count,
            (SELECT COUNT(*) FROM bookmarks WHERE fight=f.id) AS bookmark_count
            FROM fights f JOIN summaries s ON f.id=s.fight WHERE available=1 ORDER BY start DESC""")
            results = []
            for row in rows:
                item = public_fight(db, row)
                item["pilots"] = []
                item["characters"] = []
                for p in db.execute(
                    "SELECT * FROM people WHERE fight=? ORDER BY name", (row["id"],)
                ):
                    item["pilots"].append(p["name"])
                    if p["listener"]:
                        item["characters"].append(p["name"])
                results.append(item)
            return results

    def detail(self, fid):
        with self.session() as db:
            db.execute("BEGIN")
            fight = fetch(db, fid)
            return {
                "events": events(db, fight),
                "speech": [
                    dict(r)
                    for r in db.execute(
                        "SELECT * FROM speech WHERE fight=? ORDER BY start_ms,id", (fid,)
                    )
                ],
                "bookmarks": [
                    dict(r)
                    for r in db.execute(
                        "SELECT * FROM bookmarks WHERE fight=? ORDER BY ms,id", (fid,)
                    )
                ],
            }

    def update(self, fid, changes):
        with self.session() as db:
            db.execute("BEGIN IMMEDIATE")
            fetch(db, fid)
            for field in ("favorite", "note", "offset"):
                if field in changes:
                    db.execute(f"UPDATE fights SET {field}=? WHERE id=?", (changes[field], fid))
            if "offset" in changes:
                summarize(db, fetch(db, fid))

    def bookmark(self, fid, bid, values):
        with self.session() as db:
            db.execute("BEGIN IMMEDIATE")
            fight = fetch(db, fid)
            if bid is not None:
                entry = db.execute(
                    "SELECT * FROM bookmarks WHERE fight=? AND id=?", (fid, bid)
                ).fetchone()
                if not entry:
                    raise KeyError(bid)
                if values is None:
                    db.execute("DELETE FROM bookmarks WHERE id=?", (bid,))
                    return
                values = dict(entry) | values
            ms, note = values.get("ms"), values.get("note", "")
            if type(ms) is not int or not 0 <= ms <= fight["duration"]:
                raise ValueError("영상 안의 시간을 선택하세요.")
            if bid is None:
                bid = db.execute(
                    "INSERT INTO bookmarks(fight,ms,note) VALUES(?,?,?)", (fid, ms, note)
                ).lastrowid
            else:
                db.execute("UPDATE bookmarks SET ms=?,note=? WHERE id=?", (ms, note, bid))
            return {"id": bid, "ms": ms, "note": note, "fight": fid}

    def save_speech(self, fid, segments):
        with self.session() as db:
            # Consent can be revoked after the event loop hands a batch to
            # this worker. Serialize the final policy check with the writes.
            db.execute("BEGIN IMMEDIATE")
            allowed = dict(db.execute("SELECT channel,since FROM consent"))
            fight = fetch(db, fid)
            axis = axis_for(db, fight)
            count = 0
            for segment in segments:
                since = allowed.get(segment.channel)
                if since is None or segment.start < since:
                    continue
                for left, right in axis.spans(segment.start, segment.end):
                    cursor = db.execute(
                        """INSERT INTO speech(
                        fight,user_id,nickname,channel,self,start_ms,end_ms,start_utc,end_utc
                        ) VALUES(?,?,?,?,?,?,?,?,?)
                        ON CONFLICT(fight,user_id,channel,start_ms) DO UPDATE SET
                        end_ms=excluded.end_ms,end_utc=excluded.end_utc WHERE end_ms<excluded.end_ms""",
                        (
                            fid,
                            segment.user,
                            segment.name,
                            segment.channel,
                            segment.me,
                            left,
                            right,
                            axis.absolute(left),
                            axis.absolute(right - 1) + 1,
                        ),
                    )
                    count += cursor.rowcount
            return count


def fetch(db, fid):
    row = db.execute("SELECT * FROM fights WHERE id=? AND available=1", (fid,)).fetchone()
    if not row:
        raise KeyError(fid)
    return row


def select_media_version(db, filename, key):
    """Keep each file's annotations on its own row across OBS profile switches.

    The original catalog has a unique filename. A slash cannot occur in a
    basename, so inactive versions can be parked under their media key without
    rewriting the database or moving any files. Reactivate the matching row
    before the caller upserts the current version, all in the same transaction.
    """
    db.execute(
        """UPDATE fights SET filename=media_key || '/' || filename, available=0
           WHERE filename=? AND media_key<>?""",
        (filename, key),
    )
    db.execute(
        "UPDATE fights SET filename=? WHERE filename=? AND available=0 AND media_key=?",
        (filename, f"{key}/{filename}", key),
    )


def public_fight(db, row):
    item = dict(row)
    item.pop("main_key")
    item.pop("available")
    item["gaps"] = axis_for(db, row).gaps
    item["favorite"] = bool(item["favorite"])
    item["verified"] = bool(item["verified"])
    return item


def axis_for(db, row):
    gaps = tuple(
        tuple(r)
        for r in db.execute("SELECT lo,hi FROM fight_gaps WHERE fight=? ORDER BY lo", (row["id"],))
    )
    return Timeline(row["start"], row["end"], gaps)


def events(db, fight):
    axis = axis_for(db, fight)
    offset = fight["offset"]
    rows = db.execute(
        """SELECT * FROM events WHERE utc>=? AND utc<?
           AND NOT EXISTS (SELECT 1 FROM inactive_logs i WHERE i.log=events.log)
           ORDER BY utc,id""",
        (axis.start - offset, axis.end - offset),
    )
    result = []
    for row in rows:
        entry = dict(row)
        ms = axis.relative(entry["utc"] + offset)
        if ms is None:
            continue
        entry.pop("log")
        entry["ms"] = ms
        result.append(entry)
    return result


def summarize(db, fight):
    entries = events(db, fight)
    total = Counter()
    chars = set()
    people = set()
    for e in entries:
        total[e["kind"]] += e["amount"] or 0
        if e["observer"]:
            chars.add(e["observer"])
        people.update((e["source"], e["target"]))
    fid = fight["id"]
    system = next((e["system"] for e in entries if e["system"]), None)
    db.execute(
        """INSERT OR REPLACE INTO summaries
               (fight,dealt,taken,event_count,first_ms,last_ms,system) VALUES(?,?,?,?,?,?,?)""",
        (
            fid,
            total["dealt"],
            total["taken"],
            len(entries),
            entries[0]["ms"] if entries else None,
            entries[-1]["ms"] if entries else None,
            system,
        ),
    )
    db.execute("DELETE FROM people WHERE fight=?", (fid,))
    db.executemany(
        "INSERT INTO people VALUES (?,?,?)", ((fid, p, p in chars) for p in (people | chars) if p)
    )


def read_log(path: Path):
    with path.open("rb") as binary:
        header = binary.read(4)
    encoding = (
        "utf-16"
        if header.startswith((b"\xff\xfe", b"\xfe\xff"))
        else ("utf-16-le" if b"\0" in header else "utf-8-sig")
    )
    with path.open(encoding=encoding, errors="replace") as f:
        yield from read_events(f)


def log_stamp(stat):
    # Windows file identifiers can exceed the signed 64-bit SQLite INTEGER range.
    inode = stat.st_ino
    if inode > 2**63 - 1:
        inode = inode % (2**63)
    return stat.st_size, stat.st_mtime_ns, inode


def index_logs(db, folder):
    if not folder.is_dir():
        return 0
    files = {r["path"]: r for r in db.execute("SELECT * FROM logs")}
    # scandir errors must not make an inaccessible directory look empty.
    with os.scandir(folder) as entries:
        paths = {
            entry.path: Path(entry.path)
            for entry in entries
            if entry.name.lower().endswith(".txt") and entry.is_file(follow_symlinks=False)
        }
    inactive = {r[0] for r in db.execute("SELECT log FROM inactive_logs")}
    changed = 0
    affected = set()

    def affected_by(lo, hi):
        if lo is not None:
            affected.update(
                r[0]
                for r in db.execute(
                    "SELECT id FROM fights WHERE available=1 AND end-offset>? AND start-offset<=?",
                    (lo, hi),
                )
            )

    def log_range(log):
        return db.execute("SELECT min(utc),max(utc) FROM events WHERE log=?", (log,)).fetchone()

    # A move or profile change must not count both the old and new paths.
    # Retain the old rows so restoring a log does not lose its history.
    with db:
        for name, row in files.items():
            log = row["id"]
            missing = name not in paths
            if missing == (log in inactive):
                continue
            if missing:
                db.execute("INSERT INTO inactive_logs VALUES(?)", (log,))
            else:
                db.execute("DELETE FROM inactive_logs WHERE log=?", (log,))
            affected_by(*log_range(log))
            changed += 1
    for file in paths.values():
        try:
            if file.is_symlink() or not file.is_file():
                continue
            stat = file.stat()
            stamp = log_stamp(stat)
            previous = files.get(str(file))
            if previous and tuple(previous)[2:] == stamp:
                continue
            rows = list(read_log(file))
            latest = file.stat()
            if log_stamp(latest) != stamp:
                continue
        except FileNotFoundError:
            continue
        with db:
            previous_times = (None, None)
            if previous:
                previous_times = log_range(previous["id"])
                db.execute("DELETE FROM logs WHERE id=?", (previous["id"],))
            log = db.execute(
                "INSERT INTO logs(path,size,modified,inode) VALUES(?,?,?,?)", (str(file), *stamp)
            ).lastrowid
            db.executemany(
                f"INSERT INTO events(log,{EVENT_COLS}) VALUES(?,{EVENT_VALUES})",
                ((log, *astuple(e)) for e in rows),
            )
            times = [t for t in previous_times if t is not None] + [e.utc for e in rows]
            if times:
                affected_by(min(times), max(times))
        changed += 1
    with db:
        for fid in affected:
            summarize(db, fetch(db, fid))
    return changed
