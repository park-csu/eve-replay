from review import media
from review.sync import align, parse_obs


def test_align_to_obs_stop_across_midnight(tmp_path):
    path = tmp_path / "2026-12-13 23-45-01.txt"
    path.write_text("""23:59:58.162: [ffmpeg muxer: 'simple_file_output'] Writing file '/test/first.mkv'...
00:02:03.162: [obs-fightrecorder] Stopping fight recording.
00:02:04.203: [ffmpeg muxer: 'simple_file_output'] Output of file '/test/first.mkv' stopped
""")
    entries, active = parse_obs(path)
    assert not active
    entry = entries["first.mkv"]
    assert entry.stop - entry.start == 125000
    axis, method, trigger = align("first.mkv", 142000, 24000, entry, 123, 456)
    assert method == "obs-stop" and trigger == entry.start
    assert (axis.start, axis.end) == (entry.stop - 142000, entry.stop)


def test_replay_is_duration_difference(tmp_path, monkeypatch):
    merged, main = tmp_path / "Fight test.mkv", tmp_path / "test.mkv"
    main.touch()
    video = {
        "codec_type": "video",
        "codec_name": "h264",
        "avg_frame_rate": "30/1",
        "width": 640,
        "height": 360,
    }
    calls = []

    def probe(path):
        calls.append(path)
        duration = "72" if path == merged else "57"
        return {"streams": [video], "format": {"duration": duration}}

    monkeypatch.setattr(media, "probe", probe)
    assert media.inspect(merged, main).replay == 15000
    assert calls == [merged, main]
    main.unlink()
    assert media.inspect(merged, main).replay is None


def test_no_main_no_invented_replay():
    axis, method, trigger = align("unrecognized.mkv", 1000, None, None, None, 5000)
    assert trigger is None
    assert (axis.start, axis.end, method) == (4000, 5000, "fight-mtime")
