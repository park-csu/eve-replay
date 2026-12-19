import datetime as dt
import os

from conftest import add_fight

from review import media
from review.combat import parse_line
from review.index import Indexer
from review.storage import index_logs

STAMP = round(dt.datetime(2026, 12, 13, 18, 30, 15, tzinfo=dt.UTC).timestamp() * 1000)
PREFIX = "[ 2026.12.13 18:30:15 ] (combat) "
HIT = "<color=0xff00ffff><b>14</b> <font size=10>to</font> <b>Other Name[XYZ](Crow)</b> - Warrior II - Hits"


def parse(text):
    return parse_line(PREFIX + text, "Me")


def test_original_rows():
    e = parse(HIT)
    assert (e.utc, e.kind, e.source, e.target, e.target_ship, e.amount, e.module, e.hit) == (
        STAMP,
        "dealt",
        "Me",
        "Other Name",
        "Crow",
        14,
        "Warrior II",
        "Hits",
    )
    e = parse("1,222 from Test Name[T](Raven Navy Issue) - Imperial Navy Infiltrator - Grazes")
    assert (e.kind, e.amount, e.source, e.target, e.source_ship, e.module) == (
        "taken",
        1222,
        "Test Name",
        "Me",
        "Raven Navy Issue",
        "Imperial Navy Infiltrator",
    )
    assert parse("23 from Barracuda Drone - Hits").module is None
    assert parse("Your Warrior II misses A B completely - Warrior II").target == "A B"
    assert parse("Warrior II belonging to A B misses you completely - Warrior II").source == "A B"
    assert parse("55 GJ energy neutralized Claw - Small Energy Neutralizer II").amount is None
    assert parse("nonstandard event").source is None
    assert parse_line("broken", "Me") is None


def test_warp_markup():
    contact = "<font size=14><color=0xFFFFFF40><b>Omen Navy Issue</b></color></font> <font size=12><b>Name A</b> </font>"
    e = parse(f"Warp disruption attempt from {contact} to you!")
    assert (e.kind, e.source_ship, e.source, e.target) == (
        "warp",
        "Omen Navy Issue",
        "Name A",
        "Me",
    )
    e = parse(f"Warp scramble attempt from you to {contact}")
    assert (e.kind, e.source, e.target, e.target_ship) == (
        "scramble",
        "Me",
        "Name A",
        "Omen Navy Issue",
    )
    assert parse("Warp scramble attempt from First Second Third to you!").source_ship is None


def test_energy_events_keep_gj_separate_from_damage_and_preserve_transfer_direction():
    e = parse("55 GJ energy neutralized Pilot[T](Stiletto) - Small Energy Neutralizer II")
    assert (e.kind, e.source, e.target, e.amount) == ("energy", "Me", "Pilot", None)
    e = parse('+20 GJ energy drained from <font size=14>Widow</font> - Small Energy Nosferatu II')
    assert (e.kind, e.source, e.source_ship, e.target) == ("energy", None, "Widow", "Me")
    assert e.text.startswith("+20 GJ") and e.amount is None
    e = parse("-10 GJ energy drained to Pilot[T](Ishkur) - Small Energy Nosferatu II")
    assert (e.kind, e.source, e.target, e.target_ship) == ("energy", "Me", "Pilot", "Ishkur")
    assert e.text.startswith("-10 GJ") and e.amount is None


def test_one_row_per_drone_incremental_log_and_offset(store):
    add_fight(store, STAMP - 1000)
    f = store.cfg.logs / "one.txt"
    f.write_text("  Listener: Me\r\n" + (PREFIX + HIT + "\r\n") * 5)
    g = store.cfg.logs / "two.txt"
    g.write_text("  Listener: Alt\n" + PREFIX + "22 from Drone - Grazes\n", encoding="utf-16")
    with store.session() as db:
        assert db.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
        assert index_logs(db, store.cfg.logs) == 2
        assert index_logs(db, store.cfg.logs) == 0
    assert len(store.detail(1)["events"]) == 6
    summary = store.library()[0]
    assert (summary["dealt"], summary["taken"], summary["characters"]) == (70, 22, ["Alt", "Me"])
    f.write_text(f.read_text() + PREFIX + HIT + "\n")
    with store.session() as db:
        assert index_logs(db, store.cfg.logs) == 1
    assert store.library()[0]["dealt"] == 84
    store.update(1, {"offset": 1100})
    assert store.detail(1)["events"][0]["ms"] == 2100
    store.update(1, {"offset": -1200})
    assert not store.detail(1)["events"]
    assert store.library()[0]["taken"] == 0


def test_background_discovery_only_published_files(store, monkeypatch):
    folder = store.cfg.recordings
    main = folder / "2026-12-14 03-30-30.mkv"
    main.write_bytes(b"recording")
    (folder / "Replay 123.mkv").write_bytes(b"replay")
    try:
        (folder / "Fight link.mkv").symlink_to(main)
    except OSError as error:
        if getattr(error, "winerror", None) != 1314:
            raise
    idx = Indexer(store)
    assert not idx.scan()[0]
    final = folder / ("Fight " + main.name)
    final.write_bytes(b"finished")
    os.utime(final, (1070000000, 1070000000))

    def render(path, key, cache, *_args):
        (cache / key).mkdir(exist_ok=True)
        for name in ("video.mp4", "mic.m4a", "thumb.jpg"):
            (cache / key / name).touch()

    calls = []

    def inspect(path, source):
        calls.append(path.name)
        return media.Media(72000, 15000, True, 30, 1920, 1200, 2, "h264")

    monkeypatch.setattr(media, "inspect", inspect)
    monkeypatch.setattr(media, "render", render)
    monkeypatch.setattr(idx.obs, "read", lambda: ({}, True))
    assert idx.scan()[0] == [] and not calls
    monkeypatch.setattr(idx.obs, "read", lambda: ({}, False))
    assert len(idx.scan()[0]) == 1
    assert not idx.scan(force=True)[0]
    assert len(calls) == 1
    assert not store.detail(1)["speech"]
    assert main.read_bytes() == b"recording" and final.read_bytes() == b"finished"
