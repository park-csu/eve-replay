"""Read-only discovery of the Linux Fight Recorder and its active OBS profile."""

import configparser
import json
import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PORT = 8794
LEG_ID = "eve-replay"


def obs_root(home: Path) -> Path:
    default = home / ".var/app/com.obsproject.Studio/config/obs-studio"
    return Path(os.environ.get("EVE_OBS_HOME") or default).expanduser().resolve()


def legcord_root(home: Path) -> Path:
    return home / ".var/app/app.legcord.Legcord/config/legcord"


def game_logs(home: Path) -> Path:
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

    @property
    def database(self):
        return self.state / "review.sqlite3"

    @property
    def cache(self):
        return self.state / "media"

    @classmethod
    def load(cls, home: Path | None = None):
        home = home or Path.home()
        obs = obs_root(home)
        plugin = obs / "plugin_config/obs-fightrecorder/obs-fightrecorder.json"
        settings = json.loads(plugin.read_text()) if plugin.is_file() else {}
        profile = read_ini(obs / "user.ini").get("Basic", "ProfileDir", fallback="Untitled")
        ini = read_ini(obs / "basic/profiles" / profile / "basic.ini")
        advanced = ini.get("Output", "Mode", fallback="Simple") == "Advanced"
        section = "AdvOut" if advanced else "SimpleOutput"
        folder = ini.get(section, "RecFilePath" if advanced else "FilePath", fallback="")
        main = Path(os.environ.get("EVE_ORIGINALS", folder or home / "Videos/eve-recordings"))
        output = settings.get("fightrecorder_concat_output_dir") or main
        logs = settings.get("fightrecorder_logs_dir") or game_logs(home)
        paths = [
            Path(os.environ.get("EVE_REPLAY_HOME", home / ".local/share/eve-replay")),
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
        )
