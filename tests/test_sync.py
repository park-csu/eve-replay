from review import media
from review.sync import Timeline, align, parse_obs


def test_replay_not_fixed_and_encoder_delay(tmp_path):
    path = tmp_path / "2026-12-13 23-45-01.txt"
    path.write_text("""23:59:58.162: [ffmpeg muxer: 'simple_file_output'] Writing file '/test/first.mkv'...
00:02:03.162: [obs-fightrecorder] Stopping fight recording.
00:02:04.203: [ffmpeg muxer: 'simple_file_output'] Output of file '/test/first.mkv' stopped
""")
    entries, active = parse_obs(path)
    assert not active
    entry = entries["first.mkv"]
    assert entry.stop - entry.start == 125000
    axis, method, trigger, wait = align("first.mkv", 142000, 24000, entry, 123, 456)
    assert method == "obs-stop"
    assert wait == 7000
    assert axis.relative(trigger) == 17000
    assert axis.relative(entry.stop) == 142000


def test_packet_verification(monkeypatch):
    def bytes_at(start, count):
        return [
            {"pts_time": start + i / 30, "data_hash": str(i), "flags": "K" if i == 0 else ""}
            for i in range(count)
        ]

    monkeypatch.setattr(
        media, "packets", lambda path, interval: bytes_at(0 if path == "main" else 8, 8)
    )
    assert media.boundary("merged", "main", 8023) == 8000
    assert media.boundary("merged", "main", 30000) is None
    assert media.boundary("merged", "main", -5000) is None


def test_suspend_gap_skips_speech_and_events():
    axis = Timeline.ending(100000, 30000, [(54000, 64000), (74000, 84000)])
    assert axis.start == 50000
    assert axis.relative(55000) is None
    assert axis.relative(85000) == 15000
    assert axis.absolute(15000) == 85000
    assert list(axis.spans(49000, 102000)) == [(0, 4000), (4000, 14000), (14000, 30000)]
    assert list(axis.spans(75000, 78000)) == []
    assert list(axis.spans(85000, 87000)) == [(15000, 17000)]


def test_no_main_no_invented_replay():
    axis, method, trigger, wait = align("unrecognized.mkv", 1000, None, None, None, 5000)
    assert trigger is wait is None
    assert (axis.start, axis.end, method) == (4000, 5000, "fight-mtime")
