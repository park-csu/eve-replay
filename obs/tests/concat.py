#!/usr/bin/env python3
"""Check the upstream per-stream packet copy contract on both platforms."""

import argparse
import json
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path


def packets(path):
    output = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_packets",
            "-show_entries",
            "packet=stream_index,pts,dts,data_hash",
            "-show_data_hash",
            "sha256",
            "-of",
            "json",
            str(path),
        ]
    )
    streams = defaultdict(list)
    for packet in json.loads(output)["packets"]:
        streams[packet["stream_index"]].append(packet)
    return streams


def check_packets(replay, recording, merged):
    before, after, result = map(packets, (replay, recording, merged))
    assert before.keys() == after.keys() == result.keys()
    for i, stream in result.items():
        assert [p["data_hash"] for p in stream] == [p["data_hash"] for p in before[i] + after[i]], (
            f"Lost, duplicated or re-encoded packets on stream {i}"
        )
        offset = max(p["pts"] for p in before[i]) + 1
        expected = [p["pts"] for p in before[i]] + [p["pts"] + offset for p in after[i]]
        assert [p["pts"] for p in stream] == expected, f"Unexpected PTS on stream {i}"
        # Matroska demuxers can infer DTS across B-frame boundaries.
        if all(p.get("dts") == p["pts"] for p in before[i] + after[i]):
            assert [p["dts"] for p in stream] == expected
    return len(result[0])


def create_clip(path, tracks, color, width=160, priming=False, coder=None):
    args = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"color=c={color}:size={width}x120:rate=24:duration=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=700:sample_rate=48000:duration=1",
        "-map",
        "0:v",
    ] + ["-map", "1:a"] * tracks
    args += ["-c:v", "ffv1", "-c:a", "aac"]
    if coder is not None:
        args += ["-level:v", "3", "-coder:v", str(coder)]
    if priming:
        args += ["-avoid_negative_ts", "disabled"]
    else:
        # Match OBS's independent zero-based track clocks.
        args += ["-bsf:a", "setts=ts=TS-STARTPTS"]
    subprocess.run([*args, str(path)], check=True)


def verify(binary, flatpak):
    with tempfile.TemporaryDirectory(dir=binary.parent) as folder:
        root = Path(folder)
        replay = root / "Replay ' 한글.mkv"
        live = root / "Second 녹화.mkv"
        merged = root / ("Fight " + live.name)
        prefix = (
            [
                "flatpak",
                "run",
                "--unshare=network",
                f"--filesystem={binary.parent}",
                f"--cwd={root}",
                f"--command={binary}",
                "com.obsproject.Studio",
            ]
            if flatpak
            else [str(binary)]
        )

        def run(*args, success=True):
            result = subprocess.run(prefix + list(args), cwd=root, capture_output=True)
            if success:
                result.check_returncode()
            else:
                assert result.returncode == 1, result
            assert not list(root.glob(".fightrecorder-*"))

        for tracks in (2, 6):
            create_clip(replay, tracks, "yellow")
            create_clip(live, tracks, "blue")
            run()
            assert check_packets(replay, live, merged) == 48
            existing = merged.read_bytes()
            run("cleanup", success=False)
            assert merged.read_bytes() == existing and live.exists() and replay.exists()
            merged.unlink()
            run("cleanup", "missing-folder", success=False)
            assert live.exists() and replay.exists()
            run("cleanup")
            assert merged.exists() and not live.exists() and not replay.exists()
            merged.unlink()
            print(f"Original packet order, PTS/DTS and cleanup passed ({tracks} audio tracks)")

        create_clip(replay, 2, "yellow")
        # An AAC encoder delay can put the first DTS before the end of
        # the replay. Never publish a silently shortened recording.
        create_clip(live, 2, "blue", priming=True)
        assert packets(live)[1][0]["dts"] < 0
        run("cleanup", success=False)
        assert replay.exists() and live.exists() and not merged.exists()
        create_clip(live, 2, "blue", width=192)
        run("cleanup", success=False)
        assert replay.exists() and live.exists() and not merged.exists()
        # Decoder configuration is stored in the MKV track header. These
        # inputs have identical codec IDs, dimensions and audio layouts.
        create_clip(replay, 2, "yellow", coder=0)
        create_clip(live, 2, "blue", coder=1)
        originals = replay.read_bytes(), live.read_bytes()
        for mode in [(), ("cleanup",)]:
            run(*mode, success=False)
            assert (replay.read_bytes(), live.read_bytes()) == originals
            assert not merged.exists()
        print("Incompatible codec headers rejected with both originals intact")
        live.write_bytes(b"not a movie")
        run("cleanup", success=False)
        assert replay.exists() and live.read_bytes() == b"not a movie" and not merged.exists()
        print("Failed merges preserve both originals")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--flatpak", action="store_true")
    options = parser.parse_args()
    verify(options.binary.resolve(), options.flatpak)
