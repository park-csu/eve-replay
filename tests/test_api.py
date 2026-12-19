import json

import pytest
from conftest import add_fight

from review.server import Dashboard
from review.voice import now_ms

FID = "/api/fights/1"


@pytest.fixture
async def service(cfg, aiohttp_client):
    dashboard = Dashboard(cfg)
    add_fight(dashboard.store)
    client = await aiohttp_client(dashboard.app(watch=False))
    return dashboard, client


async def test_bridge_records_immediately(service):
    dashboard, client = service
    data = {
        "session": "1",
        "channel": "855555",
        "ready": True,
        "speakers": [{"id": "901234", "name": "Test"}],
        "at": now_ms() - 5000,
    }
    response = await client.post("/bridge", data=json.dumps(data))
    assert response.status == 200
    assert response.headers["Access-Control-Allow-Origin"] == "https://discord.com"
    status = await (await client.get("/api/status")).json()
    assert status["plugin"]["connected"] and status["plugin"]["count"] == 1
    assert not (await (await client.get(FID)).json())["speech"]

    await client.post("/bridge", json=data | {"speakers": [], "at": now_ms()})
    assert dashboard.voice.pending[0].name == "Test"
    await client.post("/bridge", json={"session": "1", "bye": True})
    assert not dashboard.voice.status()["connected"]


async def test_edit_fight_and_bookmarks(service):
    _, client = service
    body = {"note": "검증", "favorite": True, "offset": -1000}
    assert (await client.patch(FID, data=json.dumps(body))).status == 415
    assert (await client.patch(FID, json=body)).status == 200
    for offset in (500, 800000):
        assert (await client.patch(FID, json={"offset": offset})).status == 400
    initial = (await (await client.get("/api/fights")).json())[0]
    assert all(initial[k] == v for k, v in body.items())
    entry = await client.post(FID + "/bookmarks", json={"note": "A", "ms": 3001})
    mark = await entry.json()
    assert mark["drawing"] == []
    event = FID + "/bookmarks/" + str(mark["id"])
    assert (await client.patch(event, json={"note": "B"})).status == 200
    assert (await client.patch(event, json={"ms": 99999})).status == 400
    assert (await (await client.get(FID)).json())["bookmarks"][0]["note"] == "B"
    assert (await client.delete(event)).status == 200
    assert not (await (await client.get(FID)).json())["bookmarks"]


async def test_memo_drawing_and_note_can_be_edited_separately(service):
    _, client = service
    drawing = [
        {"tool": "arrow", "points": [[90, 20], [45, 70]], "color": "#ffda45", "dashed": True},
        {"tool": "text", "points": [[25, 15]], "text": "이탈", "color": "#ffffff", "dashed": False},
    ]
    path = FID + "/bookmarks"
    entry = await client.post(path, json={"ms": 5000, "drawing": drawing})
    mark = await entry.json()
    assert mark["drawing"] == drawing and mark["note"] == ""
    path += "/" + str(mark["id"])
    assert (await client.patch(path, json={"note": "타겟 전환"})).status == 200
    [saved] = (await (await client.get(FID)).json())["bookmarks"]
    assert saved == mark | {"note": "타겟 전환"}
    assert (await client.patch(path, json={"drawing": {}})).status == 400
    cleared = await client.patch(path, json={"drawing": []})
    assert await cleared.json() == saved | {"drawing": []}


async def test_media_ranges_and_version(service):
    dashboard, client = service
    folder = dashboard.cfg.cache / "test"
    folder.mkdir()
    (folder / "video.mp4").write_bytes(b"video-abcdef")
    (folder / "mic.m4a").write_bytes(b"mic")
    (folder / "other").touch()
    media = FID + "/media/"
    r = await client.get(media + "video.mp4?v=test", headers={"Range": "bytes=2-4"})
    assert r.status == 206 and await r.read() == b"deo"
    assert r.headers["Content-Range"] == "bytes 2-4/12"
    assert "immutable" in r.headers["Cache-Control"]
    assert (await client.get(media + "video.mp4", headers={"Range": "bytes=16-20"})).status == 416
    assert (await client.get(media + "video.mp4?v=old")).status == 404
    assert (await client.get(media + "mic.m4a")).content_type == "audio/mp4"
    assert (await client.get(media + "thumb.jpg")).status == 404
    assert (await client.get(media + "other")).status == 404
