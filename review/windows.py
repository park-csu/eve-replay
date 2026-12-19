"""Windows deployment and per-user dashboard lifecycle."""

import argparse
import asyncio
import contextlib
import json
import logging
import os
import subprocess
import sys
import time
import urllib.request
from logging.handlers import RotatingFileHandler
from pathlib import Path

from .__main__ import serve
from .config import ROOT, WINDOWS, Config, appdata, legcord_root
from .installer import atomic, configure_plugin, plugin_settings
from .media import command
from .server import Dashboard

PLUGIN = "obs-fightrecorder"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_NAME = "EVE Replay"
ENVIRONMENT = (
    "EVE_OBS_HOME",
    "EVE_LEGCORD_HOME",
    "EVE_RECORDINGS",
    "EVE_ORIGINALS",
    "EVE_GAMELOGS",
    "EVE_REPLAY_HOME",
    "EVE_PORT",
    "EVE_FFMPEG_BIN",
)


def control_dir():
    # Fixed across restarts, even when the media cache lives on another drive.
    return appdata(Path.home(), local=True) / "eve-replay"


def install_obs(source, directory):
    target = directory / PLUGIN
    for name in (f"{PLUGIN}.dll", "data/locale/en-US.ini"):
        atomic(target / name, (source / name).read_bytes())
    print(f"OBS plugin installed in {target}")


def deploy_obs():
    source = ROOT / "plugins" / PLUGIN
    if not (source / f"{PLUGIN}.dll").is_file():
        build = ROOT / "obs/build_x64"
        for args in (
            ["--preset", "windows-x64"],
            ["--build", "--preset", "windows-x64", "--parallel"],
            ["--install", build, "--config", "RelWithDebInfo", "--prefix", build / "stage"],
        ):
            subprocess.run(["cmake", *args], cwd=ROOT / "obs", check=True)
        source = build / "stage" / PLUGIN
    if override := os.environ.get("EVE_OBS_PLUGINS"):
        directory = Path(override)
    else:
        directory = Path(os.environ["ProgramData"]) / "obs-studio/plugins"
    try:
        install_obs(source, directory)
    except PermissionError as err:
        raise RuntimeError(
            "OBS를 종료하고 다시 시도하세요. ProgramData 쓰기 권한이 필요하면 "
            "관리자 터미널에서 scripts\\windows.cmd obs를 실행하세요."
        ) from err


def startup(command_line):
    import winreg

    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
        if command_line:
            winreg.SetValueEx(key, RUN_NAME, 0, winreg.REG_SZ, command_line)
        else:
            with contextlib.suppress(FileNotFoundError):
                winreg.DeleteValue(key, RUN_NAME)


def launch_args():
    python = Path(sys.executable).with_name("pythonw.exe")
    return [str(python), "-X", "utf8", str(ROOT / "scripts/dashboard.py")]


def load_settings(install=False):
    path = control_dir() / "windows.json"
    settings = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    for key, value in settings.get("environment", {}).items():
        if key in ENVIRONMENT and (not install or key not in os.environ):
            os.environ[key] = value


@contextlib.contextmanager
def dashboard_lock():
    """The OS releases an exclusive file handle even after a crash."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    path = str(control_dir() / "dashboard.lock")
    # GENERIC_WRITE, no sharing, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL
    handle = kernel.CreateFileW(path, 0x40000000, 0, None, 4, 0x80, None)
    if handle == wintypes.HANDLE(-1).value:
        if ctypes.get_last_error() != 32:  # ERROR_SHARING_VIOLATION
            raise ctypes.WinError(ctypes.get_last_error())
        yield False
        return
    try:
        yield True
    finally:
        kernel.CloseHandle(wintypes.HANDLE(handle))


def background():
    os.chdir(ROOT)
    base = control_dir()
    base.mkdir(parents=True, exist_ok=True)
    with dashboard_lock() as acquired:
        if not acquired:
            return
        request = base / "stop.request"
        request.unlink(missing_ok=True)
        logging.basicConfig(
            level=logging.INFO,
            format="%(asctime)s %(message)s",
            handlers=[
                RotatingFileHandler(
                    base / "dashboard.log", maxBytes=2**20, backupCount=2, encoding="utf-8"
                )
            ],
        )

        async def wait_for_stop():
            while not request.is_file():  # noqa: ASYNC110 - polled by a separate process
                await asyncio.sleep(0.4)

        try:
            load_settings()
            asyncio.run(serve(Dashboard(Config.load()), wait_for_stop))
        except Exception:
            logging.exception("Dashboard stopped")
            raise
        finally:
            request.unlink(missing_ok=True)


def stop():
    base = control_dir()
    if not base.is_dir():
        return
    with dashboard_lock() as acquired:
        if acquired:
            return
    (base / "stop.request").touch()
    for _ in range(100):
        time.sleep(0.2)
        with dashboard_lock() as acquired:
            if acquired:
                return
    raise RuntimeError("대시보드가 아직 종료 중입니다. 미디어 처리가 끝나면 다시 시도하세요.")


def start(cfg, open_browser=False):
    url = f"http://127.0.0.1:{cfg.port}"
    with dashboard_lock() as acquired:
        running = not acquired
    proc = None
    if not running:
        proc = subprocess.Popen(launch_args(), cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(60):
        if proc and proc.poll() is not None:
            break
        try:
            with opener.open(url + "/api/status", timeout=1) as r:
                status = json.load(r)
        except (OSError, ValueError):
            status = None
        if isinstance(status, dict) and "plugin" in status and "revision" in status:
            print(url)
            if open_browser:
                try:
                    os.startfile(url)
                except OSError as err:
                    raise RuntimeError(
                        f"대시보드가 실행 중입니다. 브라우저 주소창에 {url} 주소를 입력하세요."
                    ) from err
            return
        time.sleep(0.25)
    raise RuntimeError(f"대시보드 시작 실패. {control_dir() / 'dashboard.log'}")


def main():
    if not WINDOWS:
        raise SystemExit("Use scripts/install on Linux.")
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["install", "start", "stop", "remove", "obs"])
    parser.add_argument("--with-obs", action="store_true")
    parser.add_argument("--no-legcord", action="store_true")
    parser.add_argument("--no-autostart", action="store_true")
    parser.add_argument("--open", action="store_true", help="Open the local dashboard in a browser")
    args = parser.parse_args()
    if args.action == "obs":
        return deploy_obs()
    if args.action == "stop":
        return stop()
    base = control_dir()
    base.mkdir(parents=True, exist_ok=True)
    load_settings(install=args.action == "install")
    cfg = Config.load()
    if args.action == "remove":
        stop()
        startup(None)
        if not args.no_legcord:
            configure_plugin(cfg, legcord_root(Path.home()), remove=True)
        (base / "windows.json").unlink(missing_ok=True)
        print("대시보드와 자동 시작을 제거했습니다. OBS 플러그인과 복기 데이터는 남아 있습니다.")
        return
    if args.action == "start":
        return start(cfg, args.open)

    if not (ROOT / "web/dist/index.html").is_file():
        raise RuntimeError("Run npm --prefix web run build first.")
    for binary in ("ffmpeg", "ffprobe"):
        command(binary, "-version", timeout=10)
    cfg.state.mkdir(parents=True, exist_ok=True)
    if args.with_obs:
        if not args.no_legcord:
            plugin_settings(legcord_root(Path.home()))
        deploy_obs()
    if not args.no_legcord:
        configure_plugin(cfg, legcord_root(Path.home()))
    autostart = None if args.no_autostart else subprocess.list2cmdline(launch_args())
    stop()
    startup(autostart)
    settings = {
        "environment": {key: os.environ[key] for key in ENVIRONMENT if key in os.environ},
    }
    atomic(base / "windows.json", json.dumps(settings, ensure_ascii=False, indent=2))
    start(cfg, args.open)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        raise SystemExit(str(exc)) from exc
