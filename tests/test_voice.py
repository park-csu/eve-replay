from conftest import add_fight

from review.storage import Storage
from review.sync import Timeline
from review.voice import Voice

CHANNEL = "1234567890001"
ME = {"id": "123450", "name": "Pilot Me", "self": True}
ALT = {"id": "123451", "name": "Pilot Alt", "self": False}


def state(v, when, *speakers, channel=CHANNEL, boundary=False):
    v.snapshot(
        {
            "channel": channel,
            "ready": True,
            "at": when,
            "speakers": list(speakers),
            "boundary": boundary,
        },
        when,
    )


def test_auto_record_only_fight_overlap(store):
    add_fight(store, 10000)
    v = Voice(store.cfg.replay_seconds)
    state(v, 7000, ME)
    state(v, 8000)
    state(v, 9500, ALT)
    state(v, 12000, ME, ALT)
    state(v, 14000, ALT)
    state(v, 14200, ME, ALT)
    state(v, 15500, ME)
    state(v, 16000)
    state(v, 37000, ALT)
    state(v, 42000)
    assert not store.detail(1)["speech"]
    segments = v.matching(Timeline(10000, 40000), 42000)
    assert store.save_speech(1, segments) == 3
    assert store.save_speech(1, segments) == 0
    assert [
        (s["nickname"], s["start_ms"], s["end_ms"], bool(s["self"]))
        for s in store.detail(1)["speech"]
    ] == [
        ("Pilot Alt", 0, 5500, False),
        ("Pilot Me", 2000, 6000, True),
        ("Pilot Alt", 27000, 30000, False),
    ]
    v.expire(1000000)
    assert not v.pending and not v.open and not v.recent


def test_reconnect_and_nickname(store):
    v = Voice(store.cfg.replay_seconds)
    state(v, 2000, ME, ALT)
    state(v, 3000, ME, boundary=True)
    state(v, 3100, ME, ALT)
    state(v, 3200, ME, dict(ALT, name="Now"))
    v.disconnect(3400)
    state(v, 3450, ME)
    state(v, 4000, channel=None)
    assert [(s.name, s.start, s.end) for s in v.pending] == [
        ("Pilot Alt", 2000, 3000),
        ("Pilot Alt", 3100, 3200),
        ("Pilot Me", 2000, 3400),
        ("Now", 3200, 3400),
        ("Pilot Me", 3450, 4000),
    ]


def test_switch_channels_while_speaking(store):
    v = Voice(store.cfg.replay_seconds)
    state(v, 1000, ME)
    state(v, 2000, ME, channel="654321")
    state(v, 3000, channel=None)
    assert not v.open
    assert [(s.channel, s.start, s.end) for s in v.pending] == [
        (CHANNEL, 1000, 2000),
        ("654321", 2000, 3000),
    ]


def test_existing_catalog_keeps_annotations_and_accepts_speech(store):
    add_fight(store, 1000)
    store.update(1, {"note": "기존 메모", "offset": 1500})
    with store.session() as db:
        db.executescript("""
            ALTER TABLE fights ADD COLUMN verified INTEGER;
            ALTER TABLE fights ADD COLUMN wait INTEGER;
            CREATE TABLE consent (channel TEXT PRIMARY KEY, since INTEGER);
            CREATE TABLE clock_gaps (lo INTEGER PRIMARY KEY, hi INTEGER);
            CREATE TABLE fight_gaps (fight INTEGER, lo INTEGER, hi INTEGER);
            INSERT INTO fight_gaps VALUES (1, 1500, 2000);
            ALTER TABLE bookmarks DROP COLUMN drawing;
            INSERT INTO bookmarks VALUES (1, 1, 3000, '기존 시점 메모');
        """)
    reopened = Storage(store.cfg)
    [mark] = reopened.detail(1)["bookmarks"]
    assert (mark["ms"], mark["note"], mark["drawing"]) == (3000, "기존 시점 메모", [])
    [fight] = reopened.library()
    assert (fight["note"], fight["offset"]) == ("기존 메모", 1500)
    assert not {"verified", "wait", "gaps"}.intersection(fight)
    v = Voice(store.cfg.replay_seconds)
    state(v, 1200, ME)
    state(v, 2400)
    reopened.save_speech(1, v.pending)
    [speech] = reopened.detail(1)["speech"]
    assert (speech["start_ms"], speech["end_ms"]) == (200, 1400)


def test_memory_window_and_timeout(store):
    v = Voice(store.cfg.replay_seconds)
    state(v, 9000, ME)
    state(v, 11000)
    v.expire(13000, recording=True)
    v.expire(500000, recording=True)
    assert v.pending
    v.expire(500100)
    assert v.matching(Timeline(8000, 500000), 500100)
    v.expire(515000, published=True)
    assert not v.pending
    state(v, 521000, ALT)
    state(v, 601000, ALT)
    assert not v.pending
    assert v.open[ALT["id"]].start == 601000


def test_failed_merge_does_not_pin_speech_forever(store):
    v = Voice(store.cfg.replay_seconds)
    state(v, 10000, ME)
    state(v, 11400)
    v.expire(12000, recording=True)
    v.expire(410000, recording=True)
    v.expire(425000)
    assert len(v.pending) == 1
    v.expire(550000)
    assert not v.pending and v.pin is None
