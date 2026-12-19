import argparse
import contextlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

from .config import LEG_ID, ROOT, WINDOWS, Config, legcord_root, obs_root

UNIT = "eve-replay.service"


def atomic(path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        f.write(data if isinstance(data, bytes) else data.encode("utf-8"))
    try:
        if not WINDOWS:
            tmp.chmod(mode)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def plugin_settings(root):
    settings = root / "storage/settings.json"
    if not settings.is_file():
        raise RuntimeError("Legcord 설정 파일이 없습니다. 먼저 Legcord를 실행하세요.")
    data = json.loads(settings.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("pluginStates", {}), dict):
        raise RuntimeError("Legcord 플러그인 설정 형식을 확인하세요.")
    return settings, data


def configure_plugin(cfg, root, remove=False):
    folder = root / "plugins" / LEG_ID
    if remove and not (root / "storage/settings.json").is_file():
        return
    settings, data = plugin_settings(root)
    if remove:
        (folder / "manifest.json").unlink(missing_ok=True)
        (folder / "renderer.js").unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            folder.rmdir()
    else:
        source = (ROOT / "legcord/renderer.js").read_text(encoding="utf-8")
        atomic(folder / "renderer.js", source.replace("__EVE_PORT__", str(cfg.port)))
        atomic(folder / "manifest.json", (ROOT / "legcord/manifest.json").read_bytes())
    data.setdefault("pluginStates", {})[LEG_ID] = not remove
    atomic(
        settings, json.dumps(data, indent=4, ensure_ascii=False), settings.stat().st_mode & 0o777
    )


def quote(value):
    return json.dumps(str(value).replace("%", "%%").replace("$", "$$"), ensure_ascii=False)


def unit_text():
    environment = "\n".join(
        "Environment=" + quote(k + "=" + os.environ[k])
        for k in (
            "EVE_OBS_HOME",
            "EVE_RECORDINGS",
            "EVE_ORIGINALS",
            "EVE_GAMELOGS",
            "EVE_REPLAY_HOME",
            "EVE_PORT",
        )
        if k in os.environ
    )
    return f"""[Unit]
Description=EVE Replay combat review dashboard

[Service]
Type=simple
WorkingDirectory={str(ROOT).replace("%", "%%")}
ExecStart={quote(ROOT / ".venv/bin/python")} -m review
{environment}
Nice=10
IOSchedulingClass=idle
Restart=on-failure
RestartSec=6

[Install]
WantedBy=default.target
"""


def systemctl(*args):
    subprocess.run(["systemctl", "--user", *args], check=True)


def main():
    parser = argparse.ArgumentParser()
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--remove", action="store_true")
    action.add_argument(
        "--with-obs", action="store_true", help="OBS Flatpak용 Fight Recorder도 설치"
    )
    parser.add_argument("--no-legcord", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    if args.with_obs and os.environ.get("OBS_CONFIG_HOME"):
        os.environ.setdefault("EVE_OBS_HOME", os.environ["OBS_CONFIG_HOME"])
    cfg = Config.load()
    cfg.state.mkdir(mode=0o700, parents=True, exist_ok=True)
    unit = Path.home() / ".config/systemd/user" / UNIT
    if args.remove:
        if unit.exists():
            systemctl("disable", "--now", UNIT)
            unit.unlink()
            systemctl("daemon-reload")
        if not args.no_legcord:
            configure_plugin(cfg, legcord_root(Path.home()), True)
        print("서비스를 제거했습니다. 원본, 메모, 캐시는 보존됩니다.")
        return
    if args.with_obs:
        if not args.no_legcord:
            plugin_settings(legcord_root(Path.home()))
        subprocess.run(
            [ROOT / "obs/build-aux/install-flatpak"],
            env={**os.environ, "OBS_CONFIG_HOME": str(obs_root(Path.home()))},
            check=True,
        )
    if not args.no_legcord:
        configure_plugin(cfg, legcord_root(Path.home()))
    atomic(unit, unit_text(), 0o644)
    systemctl("daemon-reload")
    systemctl("enable", UNIT)
    systemctl("restart", UNIT)
    print(f"http://127.0.0.1:{cfg.port}")


if __name__ == "__main__":
    main()
