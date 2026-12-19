import ipaddress
import json
import sys
from pathlib import Path

import pytest
from conftest import add_fight

from review.access import is_owner
from review.installer import configure_plugin
from review.server import Dashboard
from review.voice import now_ms

WRITE = {"X-Eve-Replay": "1"}
ORIGIN = {"Origin": "https://discord.com"}
BRIDGE = "/bridge"
FID = "/api/fights/1"


@pytest.fixture
async def service(cfg, aiohttp_client):
    dashboard = Dashboard(cfg)
    add_fight(dashboard.store)
    client = await aiohttp_client(dashboard.app(watch=False))
    return dashboard, client


@pytest.mark.asyncio
async def test_bridge(service):
    dashboard, client = service
    session = "fixture-01"
    channel = "855555"
    data = {
        "key": dashboard.key,
        "session": session,
        "channel": channel,
        "ready": True,
        "speakers": [{"id": "901234", "name": "Test"}],
        "at": now_ms(),
    }
    assert (await client.post(BRIDGE, json=data)).status == 403
    assert (await client.post(BRIDGE, json=data | {"key": "broken"}, headers=ORIGIN)).status == 403
    blocked = await client.post(BRIDGE, json=data, headers=ORIGIN)
    assert (await blocked.json()) == {"allowed": None}
    assert not dashboard.voice.open
    r = await client.put("/api/consent/" + channel, headers=WRITE)
    assert r.status == 200
    allowed = await client.post(BRIDGE, data=json.dumps(data | {"at": now_ms()}), headers=ORIGIN)
    assert allowed.headers.get("Access-Control-Allow-Origin") == ORIGIN["Origin"]
    assert (await allowed.json())["allowed"] == channel
    assert len(dashboard.voice.open) == 1
    assert not (await (await client.get(FID)).json())["speech"]
    assert (await client.delete("/api/consent/" + channel, headers=WRITE)).status == 200
    assert not dashboard.voice.open
    await client.post(BRIDGE, json=data | {"bye": True}, headers=ORIGIN)
    assert not dashboard.voice.status()["connected"]


@pytest.mark.asyncio
async def test_write_controls_and_ranges(service):
    dashboard, client = service
    body = {"note": "검증", "favorite": True, "offset": -1000}
    assert (await client.patch(FID, json=body)).status == 403
    assert (await client.patch(FID, json=body, headers=WRITE | ORIGIN)).status == 403
    assert (await client.get(FID, headers={"Host": "outside.example"})).status == 403
    assert (await client.get(FID, headers=ORIGIN)).status == 403
    nav = {
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Dest": "document",
    }
    assert (await client.get(FID, headers=nav)).status == 403
    assert (await client.get("/", headers=nav | {"Sec-Fetch-Dest": "iframe"})).status == 403
    # The frontend might be unbuilt on a clean checkout.
    assert (await client.get("/", headers=nav)).status in (200, 404)
    assert (await client.patch(FID, json=body, headers=WRITE)).status == 200
    assert (await client.patch(FID, json={"offset": 800000}, headers=WRITE)).status == 400
    initial = (await (await client.get("/api/fights")).json())[0]
    assert all(initial[k] == v for k, v in body.items())
    entry = await client.post(FID + "/bookmarks", json={"note": "A", "ms": 3001}, headers=WRITE)
    bid = (await entry.json())["id"]
    event = FID + "/bookmarks/" + str(bid)
    assert (await client.patch(event, json={"note": "B"}, headers=WRITE)).status == 200
    assert (await client.patch(event, json={"ms": 99999}, headers=WRITE)).status == 400
    assert (await (await client.get(FID)).json())["bookmarks"][0]["note"] == "B"
    assert (await client.delete(event, headers=WRITE)).status == 200
    assert not (await (await client.get(FID)).json())["bookmarks"]
    folder = dashboard.cfg.cache / "test"
    folder.mkdir()
    (folder / "video.mp4").write_bytes(b"video-abcdef")
    try:
        (folder / "mic.m4a").symlink_to(dashboard.cfg.database)
    except OSError as error:
        if getattr(error, "winerror", None) != 1314:  # Windows Developer Mode disabled
            raise
    media = FID + "/media/"
    r = await client.get(media + "video.mp4", headers={"Range": "bytes=2-4"})
    assert r.status == 206 and await r.read() == b"deo"
    assert r.headers["Content-Range"] == "bytes 2-4/12"
    assert (await client.get(media + "video.mp4", headers={"Range": "bytes=16-20"})).status == 416
    assert (await client.get(media + "mic.m4a")).status == 404
    assert (await client.get(media + "../review.sqlite3")).status == 404


def test_whois_requires_exact_user_and_ip():
    ip = ipaddress.ip_address("100.100.20.21")
    node = {"User": 1, "MachineAuthorized": True, "Addresses": [str(ip) + "/32"]}
    reply = {"Node": node, "UserProfile": {"ID": 1}}
    assert is_owner(reply, ip, 1)
    assert not is_owner(reply, ip, 2)
    for bad in (
        {"Tags": ["tag:host"]},
        {"ShareeNode": True},
        {"MachineAuthorized": False},
        {"Addresses": ["100.100.20.22/32"]},
        {"Addresses": ["100.100.20.0/24"]},
    ):
        assert not is_owner(reply | {"Node": node | bad}, ip, 1)
    assert not is_owner({}, ip, 1)


def test_plugin_setup_rollback_preserves_settings(store, tmp_path: Path):
    root = tmp_path / "legcord"
    prefs = root / "storage/settings.json"
    prefs.parent.mkdir(parents=True)
    old = {"pluginStates": {"other": True}, "extendedPluginAbilities": False, "mods": []}
    prefs.write_text(json.dumps(old))
    configure_plugin(store.cfg, root)
    configure_plugin(store.cfg, root)
    assert json.loads(prefs.read_bytes())["pluginStates"]["eve-replay"] is True
    plugin = root / "plugins/eve-replay/renderer.js"
    assert "__EVE_LOCAL_KEY__" not in plugin.read_text(encoding="utf-8")
    if sys.platform != "win32":
        assert plugin.stat().st_mode & 0o777 == 0o600
    configure_plugin(store.cfg, root, True)
    assert json.loads(prefs.read_bytes()) == old and not plugin.exists()
