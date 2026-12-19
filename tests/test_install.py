import json
import os
import sys
from unittest.mock import Mock

import pytest

from review import installer
from review.config import ROOT, Config, legcord_root


@pytest.mark.skipif(sys.platform == "win32", reason="systemd and Flatpak")
@pytest.mark.parametrize(
    ("options", "home_var"),
    [
        ([], "EVE_OBS_HOME"),
        (["--with-obs"], "EVE_OBS_HOME"),
        (["--with-obs", "--no-legcord"], "OBS_CONFIG_HOME"),
    ],
)
def test_component_install(tmp_path, monkeypatch, options, home_var):
    obs = tmp_path / "OBS config"
    monkeypatch.setattr(os, "environ", {"HOME": str(tmp_path), home_var: str(obs)})
    monkeypatch.setattr(sys, "argv", ["install", *options])
    monkeypatch.setattr(installer, "systemctl", Mock())
    monkeypatch.setattr(installer.os, "umask", Mock())
    run = Mock()
    monkeypatch.setattr(installer.subprocess, "run", run)
    legcord = legcord_root(tmp_path)
    prefs = legcord / "storage/settings.json"
    prefs.parent.mkdir(parents=True)
    prefs.write_text("{}")

    installer.main()

    unit = (tmp_path / ".config/systemd/user" / installer.UNIT).read_text()
    assert f"EVE_OBS_HOME={obs}" in unit
    assert f"ExecStart={installer.quote(ROOT / '.venv/bin/python')} -m review\n" in unit
    assert Config.load().obs_logs == obs / "logs"
    renderer = legcord / "plugins/eve-replay/renderer.js"
    assert renderer.is_file() == ("--no-legcord" not in options)
    if "--with-obs" in options:
        run.assert_called_once_with(
            [ROOT / "obs/build-aux/install-flatpak"],
            env={**os.environ, "OBS_CONFIG_HOME": str(obs)},
            check=True,
        )
    else:
        run.assert_not_called()


def test_plugin_reinstall_and_remove(cfg, tmp_path):
    root = tmp_path / "legcord"
    prefs = root / "storage/settings.json"
    prefs.parent.mkdir(parents=True)
    prefs.write_text(json.dumps({"pluginStates": {"other": True}, "mods": []}))
    renderer = root / "plugins/eve-replay/renderer.js"
    renderer.parent.mkdir(parents=True)
    renderer.write_text("old plugin")
    installer.configure_plugin(cfg, root)
    assert f"127.0.0.1:{cfg.port}/bridge" in renderer.read_text(encoding="utf-8")
    assert json.loads(prefs.read_bytes())["pluginStates"]["eve-replay"] is True
    installer.configure_plugin(cfg, root, remove=True)
    assert not renderer.exists()
    assert json.loads(prefs.read_bytes()) == {
        "pluginStates": {"other": True, "eve-replay": False},
        "mods": [],
    }
