"""User-scoped deployment. Never stop OBS or Legcord or replace unrelated extensions."""

import argparse
import contextlib
import json
import os
import subprocess
import tempfile
from pathlib import Path

from .config import LEG_ID, ROOT, WINDOWS, Config, legcord_root, obs_root
from .server import bridge_key

UNIT = "eve-replay.service"
TAG = "# Managed by eve-replay"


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


def plugin_settings(cfg, root):
    folder = root / "plugins" / LEG_ID
    settings = root / "storage/settings.json"
    saved = cfg.state / "legcord-original-flag.json"
    if not settings.is_file() or settings.is_symlink():
        raise RuntimeError("Legcord 설정 파일이 없습니다. 먼저 Legcord를 실행하세요.")
    if folder.is_symlink() or folder.is_junction() or (folder.exists() and not saved.is_file()):
        raise RuntimeError("기존 Legcord 플러그인 디렉터리와 충돌합니다.")
    data = json.loads(settings.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("pluginStates", {}), dict):
        raise RuntimeError("Legcord 플러그인 설정 형식을 확인하세요.")
    return settings, folder, data


def configure_plugin(cfg, root, remove=False):
    saved = cfg.state / "legcord-original-flag.json"
    if remove and not saved.exists():
        return
    settings, folder, data = plugin_settings(cfg, root)
    states = data.setdefault("pluginStates", {})
    if remove:
        prior = json.loads(saved.read_text(encoding="utf-8"))
        if prior["present"]:
            states[LEG_ID] = prior["value"]
        else:
            states.pop(LEG_ID, None)
    else:
        if not saved.exists():
            atomic(saved, json.dumps({"present": LEG_ID in states, "value": states.get(LEG_ID)}))
        folder.mkdir(parents=True, mode=0o700, exist_ok=True)
        source = (ROOT / "legcord/renderer.js").read_text(encoding="utf-8")
        source = source.replace("__EVE_PORT__", str(cfg.port)).replace(
            "__EVE_LOCAL_KEY__", bridge_key(cfg)
        )
        atomic(folder / "renderer.js", source)
        atomic(
            folder / "manifest.json", (ROOT / "legcord/manifest.json").read_text(encoding="utf-8")
        )
        states[LEG_ID] = True
    atomic(
        settings, json.dumps(data, indent=4, ensure_ascii=False), settings.stat().st_mode & 0o777
    )
    if remove:
        (folder / "manifest.json").unlink(missing_ok=True)
        (folder / "renderer.js").unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            folder.rmdir()
        saved.unlink()


def quote(value):
    return json.dumps(str(value).replace("%", "%%").replace("$", "$$"), ensure_ascii=False)


def unit_text(cfg, tail):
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
    return f"""{TAG}
[Unit]
Description=EVE Replay combat review dashboard
After=network.target

[Service]
Type=simple
WorkingDirectory={str(ROOT).replace("%", "%%")}
ExecStart={quote(ROOT / ".venv/bin/python")} -m review{" --tailscale" if tail else ""}
{environment}
UMask=0077
Nice=10
IOSchedulingClass=idle
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths={quote(cfg.state)}
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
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
    parser.add_argument("--local-only", action="store_true")
    parser.add_argument("--no-legcord", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    if args.with_obs and os.environ.get("OBS_CONFIG_HOME"):
        os.environ.setdefault("EVE_OBS_HOME", os.environ["OBS_CONFIG_HOME"])
    cfg = Config.load()
    cfg.state.mkdir(mode=0o700, parents=True, exist_ok=True)
    unit = Path.home() / ".config/systemd/user" / UNIT
    if unit.is_symlink() or (unit.exists() and not unit.read_text().startswith(TAG + "\n")):
        raise SystemExit("동일한 이름의 기존 서비스가 있습니다.")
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
            plugin_settings(cfg, legcord_root(Path.home()))
        subprocess.run(
            [ROOT / "obs/build-aux/install-flatpak"],
            env={**os.environ, "OBS_CONFIG_HOME": str(obs_root(Path.home()))},
            check=True,
        )
    if not args.no_legcord:
        configure_plugin(cfg, legcord_root(Path.home()))
    atomic(unit, unit_text(cfg, not args.local_only), 0o644)
    systemctl("daemon-reload")
    systemctl("enable", UNIT)
    systemctl("restart", UNIT)
    print(f"http://127.0.0.1:{cfg.port}")


if __name__ == "__main__":
    main()
