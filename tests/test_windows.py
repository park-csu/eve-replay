import asyncio
import contextlib
import io
import json
import os
import sys
import uuid
from unittest.mock import Mock

import pytest

from review import access, config, windows
from review.config import Config
from review.index import Indexer
from review.storage import Storage, log_stamp
from review.sync import parse_obs


@pytest.fixture
def windows_home(tmp_path, monkeypatch):
    for name in windows.ENVIRONMENT:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(config, "WINDOWS", True)
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    return tmp_path


@pytest.mark.parametrize("advanced", [False, True])
def test_obs_discovery(windows_home, advanced, monkeypatch):
    home = windows_home
    obs = home / "Roaming/obs-studio"
    profile = obs / "basic/profiles/전투 기록"
    profile.mkdir(parents=True)
    ini = obs / ("user.ini" if advanced else "global.ini")
    ini.write_text("[Basic]\nProfileDir=전투 기록\n", encoding="utf-8-sig")
    main = home / "한글 원본"
    location = str(main).replace("\\", "\\\\")
    section = (
        "[Output]\nMode=Advanced\n[AdvOut]\nRecFilePath="
        if advanced
        else "[SimpleOutput]\nFilePath="
    )
    (profile / "basic.ini").write_text(f"{section}{location}\nRecRBTime=42\n", encoding="utf-8-sig")
    cfg = Config.load(home)
    assert cfg.originals == cfg.recordings == main
    assert cfg.state == home / "Local/eve-replay"
    assert cfg.logs == home / "Documents/EVE/logs/Gamelogs"
    assert cfg.obs_logs == obs / "logs"
    assert cfg.replay_seconds == 42
    assert config.legcord_root(home) == home / "Roaming/legcord"

    folder = obs / "plugin_config/obs-fightrecorder"
    folder.mkdir(parents=True)
    data = {
        "fightrecorder_logs_dir": str(home / "로그"),
        "fightrecorder_concat_output_dir": str(home / "병합"),
    }
    (folder / "obs-fightrecorder.json").write_text(
        json.dumps(data, ensure_ascii=False), encoding="utf-8-sig"
    )
    cfg = Config.load(home)
    assert cfg.originals == main
    assert cfg.logs == home / "로그" and cfg.recordings == home / "병합"
    monkeypatch.setenv("EVE_LEGCORD_HOME", str(home / "Portable"))
    assert config.legcord_root(home) == home / "Portable"
    monkeypatch.setenv("EVE_REPLAY_HOME", str(cfg.recordings / "cache"))
    with pytest.raises(ValueError):
        Config.load(home)


def test_running_indexer_follows_profile_and_plugin_changes(windows_home, monkeypatch):
    home = windows_home
    obs = home / "Roaming/obs-studio"
    logs = home / "Gamelogs"
    logs.mkdir()
    monkeypatch.setenv("EVE_GAMELOGS", str(logs))
    for name in ("A", "B"):
        folder = obs / "basic/profiles" / name
        folder.mkdir(parents=True)
        (home / name).mkdir()
        (folder / "basic.ini").write_text(
            f"[SimpleOutput]\nFilePath={home / name}\nRecRBTime={120 if name == 'B' else 30}\n",
            encoding="utf-8",
        )
    active = obs / "user.ini"
    active.write_text("[Basic]\nProfileDir=A\n")
    index = Indexer(Storage(Config.load(home)))
    index.scan()
    assert index.cfg.recordings == home / "A"
    active.write_text("[Basic]\nProfileDir=B\n")
    index.scan()
    assert index.cfg.recordings == home / "B" and index.cfg.replay_seconds == 120
    settings = obs / "plugin_config/obs-fightrecorder/obs-fightrecorder.json"
    settings.parent.mkdir(parents=True)
    settings.write_text("{")
    index.scan()
    assert "config" in index.errors and index.cfg.recordings == home / "B"
    settings.write_text(json.dumps({"fightrecorder_concat_output_dir": str(home / "A")}))
    index.scan()
    assert index.cfg.recordings == home / "A" and index.cfg.originals == home / "B"
    assert not index.errors


def test_windows_obs_names_and_upstream_stop(tmp_path):
    file = tmp_path / "2026-12-12 01-02-03.txt"
    file.write_text(
        r"""01:02:03.123: [ffmpeg muxer: 'simple_file_output'] Writing file 'C:\영상\한글 01.mkv'...
01:04:03.123: obs-fightrecorder stopped recording
01:04:04.456: [ffmpeg muxer: 'simple_file_output'] Output of file 'C:/영상/한글 01.mkv' stopped
""",
        encoding="utf-8-sig",
    )
    captures, active = parse_obs(file)
    item = captures["한글 01.mkv"]
    assert item.closed > item.stop and item.stop - item.start == 120000
    assert not active


def test_windows_log_id_fits_sqlite():
    large = Mock(st_size=100, st_mtime_ns=200, st_ino=2**110 + 999)
    assert log_stamp(large) == (100, 200, 999)


def test_obs_deployment_does_not_overwrite_foreign_plugin(tmp_path):
    source = tmp_path / "프로그 램"
    parent = tmp_path / "plugins"
    dll = "obs-fightrecorder.dll"
    locale = "data/locale/en-US.ini"
    target = parent / windows.PLUGIN
    (source / "data/locale").mkdir(parents=True)
    (source / dll).write_bytes(b"test DLL")
    (source / locale).write_text("Name=Fight Recorder", encoding="utf-8")
    windows.install_obs(source, parent)
    assert (target / locale).read_bytes() == (source / locale).read_bytes()
    (source / dll).write_bytes(b"updated DLL")
    windows.install_obs(source, parent)
    assert (target / dll).read_bytes() == b"updated DLL"
    (target / dll).write_bytes(b"other DLL")
    with pytest.raises(RuntimeError):
        windows.install_obs(source, parent)
    assert (target / dll).read_bytes() == b"other DLL"


def test_windows_install_and_rollback(windows_home, monkeypatch):
    # Only the per-user startup entry and process spawning are substituted.
    home = windows_home
    monkeypatch.setattr(windows, "WINDOWS", True)
    monkeypatch.setattr(windows, "ROOT", home)
    monkeypatch.setattr(windows, "start", Mock())
    monkeypatch.setattr(windows, "stop", Mock())
    monkeypatch.setattr(windows, "startup", Mock())
    monkeypatch.setattr(windows, "command", Mock())
    monkeypatch.setattr(windows, "deploy_obs", Mock())
    monkeypatch.setenv("EVE_PORT", "18794")
    monkeypatch.setenv("EVE_GAMELOGS", str(home / "logs"))
    leg = home / "Roaming/legcord"
    (leg / "storage").mkdir(parents=True)
    (home / "web/dist").mkdir(parents=True)
    (home / "web/dist/index.html").touch()
    settings = leg / "storage/settings.json"
    original = {"title": "보존", "pluginStates": {"eve-replay": False, "another": True}}
    settings.write_text(json.dumps(original, ensure_ascii=False), encoding="utf-8-sig")
    monkeypatch.setattr(sys, "argv", ["windows", "install", "--with-obs"])
    saved_preferences = settings.read_bytes()
    settings.write_text('{"pluginStates": []}', encoding="utf-8")
    with pytest.raises(RuntimeError):
        windows.main()
    windows.deploy_obs.assert_not_called()
    settings.write_bytes(saved_preferences)
    windows.main()
    windows.deploy_obs.assert_called_once()
    windows.startup.assert_called_once()
    renderer = leg / "plugins/eve-replay/renderer.js"
    assert "127.0.0.1:18794/bridge" in renderer.read_text(encoding="utf-8")
    assert json.loads(settings.read_bytes())["pluginStates"]["eve-replay"]
    saved = home / "Local/eve-replay/windows.json"
    assert not json.loads(saved.read_bytes())["tailscale"]
    monkeypatch.delenv("EVE_PORT")
    monkeypatch.setattr(sys, "argv", ["windows", "remove"])
    windows.main()
    assert os.environ["EVE_PORT"] == "18794"
    assert not saved.exists() and not renderer.exists()
    assert json.loads(settings.read_bytes()) == original


@pytest.mark.skipif(sys.platform != "win32", reason="Win32 file sharing")
def test_exclusive_dashboard_handle(windows_home):
    windows.control_dir().mkdir(parents=True)
    with windows.dashboard_lock() as first, windows.dashboard_lock() as second:
        assert first and not second
    with windows.dashboard_lock() as third:
        assert third


@pytest.mark.skipif(sys.platform != "win32", reason="Win32 local named pipe")
async def test_local_api_named_pipe(cfg, monkeypatch):
    name = rf"\\.\pipe\eve-replay-test-{uuid.uuid4()}"
    monkeypatch.setattr(access, "PIPE", name)
    seen = []

    class Server(asyncio.Protocol):
        def connection_made(self, transport):
            self.transport = transport

        def data_received(self, data):
            seen.append(data)
            self.transport.write(
                b'HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}'
            )
            self.transport.close()

    loop = asyncio.get_running_loop()
    servers = await loop.start_serving_pipe(Server, name)
    client = access.Access(cfg)
    try:
        assert await client.api("status", peers="false") == {"ok": True}
        assert b"GET /localapi/v0/status?peers=false " in seen[0]
    finally:
        await client.close()
        for server in servers:
            server.close()


def test_failed_browser_launch_does_not_restart_service(cfg, monkeypatch):
    opener = Mock()
    opener.open.return_value = io.BytesIO(b'{"plugin": {}, "revision": 0}')
    monkeypatch.setattr(windows, "dashboard_lock", lambda: contextlib.nullcontext(False))
    monkeypatch.setattr(windows.urllib.request, "build_opener", lambda *_: opener)
    launch = Mock(side_effect=OSError("no default browser"))
    monkeypatch.setattr(os, "startfile", launch, raising=False)
    with pytest.raises(RuntimeError, match="127.0.0.1"):
        windows.start(cfg, open_browser=True)
    opener.open.assert_called_once()
    launch.assert_called_once_with(f"http://127.0.0.1:{cfg.port}")
