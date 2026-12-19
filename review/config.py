"""Read-only discovery of Fight Recorder and its active OBS profile."""

import configparser
import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PORT = 8794
LEG_ID = "eve-replay"


WINDOWS = sys.platform == "win32"


def appdata(home: Path, local=False) -> Path:
    key = "LOCALAPPDATA" if local else "APPDATA"
    return Path(os.environ.get(key) or home / "AppData" / ("Local" if local else "Roaming"))


def windows_folder(home: Path, name: str, csidl: int) -> Path:
    # Windows may redirect Documents to OneDrive or another drive.
    if sys.platform == "win32" and home == Path.home():
        import ctypes

        path = ctypes.create_unicode_buffer(260)
        if ctypes.windll.shell32.SHGetFolderPathW(None, csidl, None, 0, path) == 0 and path.value:
            return Path(path.value)
    return home / name


def obs_root(home: Path) -> Path:
    default = (
        appdata(home) / "obs-studio"
        if WINDOWS
        else home / ".var/app/com.obsproject.Studio/config/obs-studio"
    )
    return Path(os.environ.get("EVE_OBS_HOME") or default).expanduser().resolve()


def legcord_root(home: Path) -> Path:
    default = (
        appdata(home) / "legcord"
        if WINDOWS
        else home / ".var/app/app.legcord.Legcord/config/legcord"
    )
    return Path(os.environ.get("EVE_LEGCORD_HOME") or default).expanduser().resolve()


def game_logs(home: Path) -> Path:
    if WINDOWS:
        return windows_folder(home, "Documents", 5) / "EVE/logs/Gamelogs"
    proton = "steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents"
    docs = [
        home / base / proton
        for base in (
            ".local/share/Steam",
            ".steam/steam",
            ".var/app/com.valvesoftware.Steam/data/Steam",
        )
    ] + [home / "Documents", home / ".wine/drive_c/users" / home.name / "Documents"]
    paths = [p / "EVE/logs/Gamelogs" for p in docs]
    return next((p for p in paths if p.is_dir()), paths[0])


def read_ini(path: Path) -> configparser.ConfigParser:
    ini = configparser.ConfigParser(interpolation=None, strict=False)
    ini.read(path, encoding="utf-8-sig")
    return ini


@dataclass(frozen=True)
class Config:
    state: Path
    recordings: Path
    originals: Path
    logs: Path
    obs_logs: Path
    replay_seconds: int = 34
    port: int = DEFAULT_PORT
    home: Path | None = field(default=None, compare=False, repr=False)

    @property
    def database(self):
        return self.state / "review.sqlite3"

    @property
    def cache(self):
        return self.state / "media"

    def refresh(self):
        """Follow changes to the active OBS profile without moving live service state."""
        if self.home is None:
            return self
        updated = Config.load(self.home)
        if (updated.state, updated.port) != (self.state, self.port):
            raise ValueError("저장소나 포트를 바꾼 경우 서비스를 다시 시작하세요.")
        return updated

    @classmethod
    def load(cls, home: Path | None = None):
        home = home or Path.home()
        obs = obs_root(home)
        plugin = obs / "plugin_config/obs-fightrecorder/obs-fightrecorder.json"
        settings = json.loads(plugin.read_text(encoding="utf-8-sig")) if plugin.is_file() else {}
        if not isinstance(settings, dict):
            raise ValueError("Fight Recorder 설정 형식을 확인하세요.")
        profile = read_ini(obs / "user.ini").get("Basic", "ProfileDir", fallback=None)
        if not profile:
            profile = read_ini(obs / "global.ini").get("Basic", "ProfileDir", fallback="Untitled")
        ini = read_ini(obs / "basic/profiles" / profile / "basic.ini")
        advanced = ini.get("Output", "Mode", fallback="Simple") == "Advanced"
        section = "AdvOut" if advanced else "SimpleOutput"
        folder = ini.get(section, "RecFilePath" if advanced else "FilePath", fallback="")
        state_dir = home / ".local/share/eve-replay"
        default_recordings = home / "Videos/eve-recordings"
        if WINDOWS:
            state_dir = appdata(home, local=True) / "eve-replay"
            default_recordings = windows_folder(home, "Videos", 14)
            # libobs escapes backslashes in INI values.
            folder = folder.replace("\\\\", "\\")
        main = Path(os.environ.get("EVE_ORIGINALS", folder or default_recordings))
        output = settings.get("fightrecorder_concat_output_dir") or main
        logs = settings.get("fightrecorder_logs_dir") or game_logs(home)
        paths = [
            Path(os.environ.get("EVE_REPLAY_HOME", state_dir)),
            Path(os.environ.get("EVE_RECORDINGS", output)),
            main,
            Path(os.environ.get("EVE_GAMELOGS", logs)),
            obs / "logs",
        ]
        state, recordings, originals, logs, obs_logs = (p.expanduser().resolve() for p in paths)
        if any(
            state == p or state.is_relative_to(p) for p in (recordings, originals, logs, obs_logs)
        ):
            raise ValueError("데이터 저장소는 원본 디렉터리와 분리하세요.")
        return cls(
            state,
            recordings,
            originals,
            logs,
            obs_logs,
            ini.getint(section, "RecRBTime", fallback=34),
            int(os.environ.get("EVE_PORT", DEFAULT_PORT)),
            home,
        )
