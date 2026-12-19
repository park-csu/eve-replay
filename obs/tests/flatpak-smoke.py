#!/usr/bin/env python3
"""Exercise the built plugin with a private OBS profile and headless Sway."""

import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from concat import check_packets

PROJECT = Path(__file__).resolve().parents[1]
NAME = "obs-fightrecorder"
APP = "com.obsproject.Studio"


def wait_for(predicate, timeout, message):
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise TimeoutError(message)
        time.sleep(0.1)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def configure(root, args):
    obs = root / "config/obs-studio"
    plugin = obs / "plugins" / NAME
    binary = plugin / "bin/64bit"
    binary.mkdir(parents=True)
    shutil.copy2(PROJECT / "build_flatpak" / f"{NAME}.so", binary)
    shutil.copytree(PROJECT / "data", plugin / "data")
    (root / "captures").mkdir()
    write(root / "logs/old.txt", "(combat) historical event\n")
    write(
        obs / "plugin_config" / NAME / f"{NAME}.json",
        json.dumps(
            {
                "fightrecorder_logs_dir": str(root / "logs"),
                "fightrecorder_grace_period": args.grace,
            }
        ),
    )
    write(
        obs / "user.ini",
        """[General]
FirstRun=true
ConfirmOnExit=false
[Basic]
Profile=Demo
ProfileDir=Demo
SceneCollection=Test
SceneCollectionFile=Test.json
[BasicWindow]
SysTrayEnabled=false
""",
    )
    write(
        obs / "basic/profiles/Demo/basic.ini",
        f"""[General]
Name=Demo
[Output]
Mode=Simple
[SimpleOutput]
FilePath={root}/captures
RecFormat2=mkv
RecQuality=Small
RecRB=true
RecRBTime=30
RecRBSize=4096
RecRBPrefix=Replay
RecEncoder={args.encoder}
RecTracks=63
[Video]
BaseCX=640
BaseCY=360
OutputCX=640
OutputCY=360
FPSCommon=30
""",
    )
    write(
        obs / "basic/scenes/Test.json",
        json.dumps(
            {
                "name": "Test",
                "current_scene": "Scene",
                "current_program_scene": "Scene",
                "sources": [
                    {
                        "name": "Color",
                        "id": "color_source",
                        "versioned_id": "color_source_v3",
                        "settings": {"width": 640, "height": 360, "color": 4288707327},
                    },
                    {
                        "name": "Scene",
                        "id": "scene",
                        "settings": {
                            "id_counter": 1,
                            "items": [{"name": "Color", "visible": True, "id": 1}],
                        },
                    },
                ],
                "scene_order": [{"name": "Scene"}],
            }
        ),
    )


def check(root, args, log):
    wait_for(lambda: "==== Replay Buffer Start" in log.read_text(), 25, "replay start")
    time.sleep(12)
    out = root / "captures"
    assert not list(out.iterdir()), "historical combat triggered recording"
    write(root / "logs/new.txt", "[ now ] (combat) first event\r\n")
    wait_for(lambda: "==== Recording Start" in log.read_text(), 4, "recording start")
    time.sleep(3)
    reset = time.monotonic()
    with (root / "logs/old.txt").open("a") as second:
        second.write("[ now ] (notify) test has applied bonuses to fleet\r\n")
    wait_for(lambda: "Stopping fight recording." in log.read_text(), args.grace + 5, "grace")
    elapsed = time.monotonic() - reset
    assert args.grace - 0.2 <= elapsed <= args.grace + 1.5, elapsed
    wait_for(lambda: "Saved merged fight:" in log.read_text(), 30, "merge")
    text = log.read_text()
    assert "warning: [obs-fightrecorder]" not in text
    assert text.count("==== Recording Start") == text.count("==== Recording Stop") == 1
    assert len(list(out.glob("*.mkv"))) == 3
    replay, live, merged = [
        next(out.glob(pattern)) for pattern in ("Replay*.mkv", "20*.mkv", "Fight*.mkv")
    ]
    frames = check_packets(replay, live, merged)
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-xerror",
            "-i",
            str(merged),
            "-map",
            "0",
            "-fps_mode",
            "passthrough",
            "-enc_time_base:v",
            "demux",
            "-f",
            "null",
            "-",
        ],
        check=True,
    )
    print(f"Verified {frames} video packets and all tracks. Stop after {elapsed:.2f}s.")


def smoke(root, args):
    configure(root, args)
    env = dict(
        os.environ,
        WLR_BACKENDS="headless",
        WLR_RENDERER="pixman",
        WLR_HEADLESS_OUTPUTS="1",
        TEST_ROOT=str(root),
    )
    for key in ("SWAYSOCK", "WAYLAND_DISPLAY", "DISPLAY"):
        env.pop(key, None)
    write(
        root / "sway.conf",
        """output * mode 1280x800
xwayland disable
exec echo "$WAYLAND_DISPLAY $SWAYSOCK" > "$TEST_ROOT/wayland"
""",
    )
    log = root / "obs.log"
    with subprocess.Popen(["sway", "-c", str(root / "sway.conf")], env=env) as sway:
        try:
            ready = root / "wayland"
            wait_for(lambda: ready.exists() and ready.stat().st_size, 10, "headless Sway")
            display, socket = ready.read_text().split()
            assert display != os.environ.get("WAYLAND_DISPLAY")
            assert socket != os.environ.get("SWAYSOCK")
            command = [
                "flatpak",
                "run",
                "--unshare=network",
                "--nosocket=pulseaudio",
                "--nofilesystem=host",
                "--nofilesystem=xdg-run/pipewire-0",
                f"--filesystem={root}",
                "--command=sh",
                APP,
                "-c",
                'export XDG_CONFIG_HOME="$1/config" XDG_DATA_HOME="$1/data" '
                'XDG_CACHE_HOME="$1/cache" XDG_STATE_HOME="$1/state" QT_QPA_PLATFORM=wayland; '
                "exec /app/bin/obs --multi --disable-updater --verbose",
                "sh",
                str(root),
            ]
            with (
                log.open("w") as stream,
                subprocess.Popen(
                    command,
                    env=dict(env, WAYLAND_DISPLAY=display),
                    stdout=stream,
                    stderr=subprocess.STDOUT,
                ) as obs,
            ):
                try:
                    check(root, args, log)
                except Exception:
                    print(log.read_text()[-3500:])
                    raise
                finally:
                    subprocess.run(
                        ["swaymsg", "-s", socket, '[app_id="com.obsproject.Studio"] kill'],
                        check=False,
                    )
                    try:
                        obs.wait(12)
                    except subprocess.TimeoutExpired:
                        obs.terminate()
            assert obs.returncode == 0, obs.returncode
        finally:
            sway.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--encoder", choices=("qsv", "x264"), default="x264")
    parser.add_argument("--grace", type=int, default=10)
    options = parser.parse_args()
    if not 10 <= options.grace <= 99999:
        parser.error("grace must be between 10 and 99999 seconds")
    with tempfile.TemporaryDirectory(
        prefix="fightrecorder-", dir=PROJECT / "build_flatpak"
    ) as folder:
        smoke(Path(folder), options)
