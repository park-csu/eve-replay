import datetime as dt
import os

from conftest import add_fight

from review import media
from review.combat import parse_line
from review.index import Indexer
from review.storage import Storage, index_logs
from review.voice import Segment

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
    e = parse("+20 GJ energy drained from <font size=14>Widow</font> - Small Energy Nosferatu II")
    assert (e.kind, e.source, e.source_ship, e.target) == ("energy", None, "Widow", "Me")
    assert e.text.startswith("+20 GJ") and e.amount is None
    e = parse("-10 GJ energy drained to Pilot[T](Ishkur) - Small Energy Nosferatu II")
    assert (e.kind, e.source, e.target, e.target_ship) == ("energy", "Me", "Pilot", "Ishkur")
    assert e.text.startswith("-10 GJ") and e.amount is None
    e = parse("+10.5 GJ energy drained from Other[T](Crow) - Small Energy Nosferatu II")
    assert (e.kind, e.source, e.target, e.amount) == ("energy", "Other", "Me", None)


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
    store.update(1, {"offset": 1000})
    assert store.detail(1)["events"][0]["ms"] == 2000
    store.update(1, {"offset": -2000})
    assert not store.detail(1)["events"]
    assert store.library()[0]["taken"] == 0


def test_pilot_list_skips_rats_but_keeps_their_combat_events(store):
    add_fight(store, STAMP - 1000)
    lines = [
        HIT,
        "48 from Centatis Wraith - Grazes",
        "346 from Sansha Cruise Missile Battery - Mjolnir Cruise Missile - Hits",
        "326 to Sansha's Demonwight Stormlord - 425mm AutoCannon II - Hits",
        "Centatis Specter misses you completely",
        "Your Warrior II misses Centatis Specter completely - Warrior II",
        "Your Warrior II misses Scout Alt completely - Warrior II",
        "Other Gunner misses you completely - Small Focused Pulse Laser II",
        "Warrior II belonging to Drone Owner misses you completely - Warrior II",
        "27 from Other Gunner - Heavy Pulse Laser II - Hits",
        "Warp disruption attempt from Guristas Icejacker Gila to ORE Frostguard Fennec",
        "Warp scramble attempt from you to <font size=14>Claw</font> <font size=12>Scout</font>",
        "14 GJ energy neutralized Sansha's Darkling Frostwight - Sansha's Darkling Frostwight",
    ]
    (store.cfg.logs / "mixed.txt").write_text(
        "Listener: Me\n" + "".join(PREFIX + line + "\n" for line in lines)
    )
    with store.session() as db:
        index_logs(db, store.cfg.logs)
    [fight] = store.library()
    assert fight["pilots"] == [
        "Drone Owner",
        "Me",
        "Other Gunner",
        "Other Name",
        "Scout",
        "Scout Alt",
    ]
    assert fight["characters"] == ["Me"]
    assert (fight["dealt"], fight["taken"], fight["event_count"]) == (340, 421, len(lines))
    events = store.detail(1)["events"]
    assert events[1]["source"] == "Centatis Wraith"
    assert events[3]["target"] == "Sansha's Demonwight Stormlord"


def test_existing_pilot_lists_are_rebuilt_from_stored_events(store):
    add_fight(store, STAMP - 1000)
    with store.session() as db:
        db.execute("PRAGMA user_version=1")
        db.execute("INSERT INTO people VALUES (1, 'Centatis Wraith', 0)")
        db.execute(
            """INSERT INTO events(utc,observer,kind,text,amount,source,target)
               VALUES (?, 'Me', 'taken', '48 from Centatis Wraith - Grazes', 48, 'Centatis Wraith', 'Me')""",
            (STAMP,),
        )
    [fight] = Storage(store.cfg).library()
    assert fight["pilots"] == ["Me"]
    assert fight["taken"] == 48


def test_log_rename_removal_and_restore_do_not_duplicate_hits(store, tmp_path):
    add_fight(store, STAMP - 1000)
    root = store.cfg.logs
    first = root / "one.txt"
    first.write_text("Listener: Me\n" + (PREFIX + HIT + "\n") * 2)

    def damage():
        with store.session() as db:
            index_logs(db, root)
        return store.library()[0]["dealt"]

    assert damage() == 28
    second = first.rename(root / "two.TXT")
    assert damage() == 28
    assert len(store.detail(1)["events"]) == 2
    second.rename(tmp_path / "away.txt")
    assert damage() == 0
    (tmp_path / "away.txt").rename(first)
    assert damage() == 28
    with store.session() as db:
        assert index_logs(db, root) == 0
        assert index_logs(db, tmp_path / "not-mounted") == 0
    assert len(store.detail(1)["events"]) == 2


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
        return media.Media(72000, 15000, 30, 1920, 1200, 2, "h264")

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
    main.unlink()
    assert not idx.scan(force=True)[0]
    assert store.library()[0]["replay"] == 15000


def test_replacing_same_name_does_not_transfer_private_history(store, monkeypatch, tmp_path):
    idx = Indexer(store)
    video = store.cfg.recordings / "Fight session.mkv"
    video.write_bytes(b"first")
    os.utime(video, (1070000000, 1070000000))
    monkeypatch.setattr(
        media, "inspect", lambda *_: media.Media(30000, None, 30, 640, 360, 1, "h264")
    )
    monkeypatch.setattr(media, "render", lambda *_: None)
    [(fid, timeline)], _ = idx.scan()
    store.update(fid, {"favorite": True, "note": "private", "offset": 1000})
    store.bookmark(fid, None, {"note": "first", "ms": 4000})
    store.save_speech(
        fid, [Segment("12345", "Me", "123456", True, timeline.start + 500, timeline.end)]
    )
    original = video.rename(tmp_path / "old.mkv")
    video.write_bytes(b"second")
    os.utime(video, (1070000100, 1070000100))
    [(new, _)], _ = idx.scan()
    assert new != fid
    [item] = store.library()
    assert item["filename"] == video.name and not item["note"] and not item["favorite"]
    assert item["offset"] == 0 and not item["speech_count"] and not item["bookmark_count"]
    original.replace(video)
    idx.scan(force=True)
    [restored] = store.library()
    assert restored["id"] == fid and restored["note"] == "private"
    assert restored["offset"] == 1000 and restored["favorite"]
    assert restored["speech_count"] == restored["bookmark_count"] == 1
