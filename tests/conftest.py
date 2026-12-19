from pathlib import Path

import pytest

from review.config import Config
from review.storage import Storage
from review.voice import now_ms


@pytest.fixture
def cfg(tmp_path: Path):
    cfg = Config(
        tmp_path / "state",
        tmp_path / "videos",
        tmp_path / "videos",
        tmp_path / "logs",
        tmp_path / "obs",
    )
    for directory in (cfg.recordings, cfg.logs, cfg.obs_logs):
        directory.mkdir()
    return cfg


@pytest.fixture
def store(cfg):
    return Storage(cfg)


def add_fight(store, start=None, duration=30000):
    if start is None:
        start = now_ms() - duration
    with store.session() as db:
        db.execute(
            """INSERT INTO fights(id,filename,media_key,start,end,duration,replay,fps,tracks)
                   VALUES (1,'Fight test.mkv','test',?,?,?,10000,30,2)""",
            (start, start + duration, duration),
        )
        db.execute("INSERT INTO summaries VALUES (1,0,0,0,NULL,NULL,NULL)")
