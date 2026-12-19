# EVE Replay

English | [한국어](README.ko.md)

Local (`127.0.0.1`) EVE Online combat reviewer. Records fights via OBS and plays back video, 1-second combat logs, and Discord voice speakers on one timeline at `http://127.0.0.1:8794`.

**Downloads**: [Windows x64 ZIP](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Windows-x64.zip) · [Linux x86_64 tar.gz](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Linux-x86_64.tar.gz) · [Releases & SHA-256](https://github.com/park-csu/eve-replay/releases/latest)

## Quick Start

### 1. Prepare OBS (and optionally Legcord)
- **OBS Studio 33**: Set Recording Format to **MKV** (H.264 + AAC recommended for browser playback), enable **Settings → Output → Replay Buffer**, and turn off automatic file splitting.
- **Legcord 1.3.x** *(optional, for voice speaker lanes)*: Launch once so its config directory exists.
- Close both OBS and Legcord before installing.

### 2. Install & Run

**Windows x64 (ZIP)**
1. Extract `EVE-Replay-Windows-x64.zip` to a permanent folder (Python, FFmpeg/FFprobe, and the web build are bundled).
2. Run `Install.cmd`.
3. Use `Dashboard.cmd` to open, `Stop.cmd` to stop, and `Rollback.cmd` to uninstall.

**Linux Flatpak (tar.gz)**
Requires OBS Studio Flatpak, systemd user session, `uv`, `ffmpeg`, and `ffprobe` (plus Legcord Flatpak for voice tracking).

```sh
tar -xzf EVE-Replay-Linux-x86_64.tar.gz
cd EVE-Replay-Linux-x86_64
./Install.sh
```

Options for both installers: `--no-legcord` skips Legcord setup; Windows also supports `--no-autostart`.

### 3. Verify
1. Open OBS → **Tools → Fight Recorder**: check the Gamelogs folder, Replay Buffer, and **Merge replay and recording**.
2. Open `http://127.0.0.1:8794`. When Legcord is in a voice channel, speaker intervals record automatically (check status in **연결 및 설정** / Settings).

## How It Works
- **Record & Merge (`obs/`)**: Watches English EVE Gamelogs for `combat` or `has applied bonuses to`, starts recording + saves the replay buffer, stops 120s after the last hit (manual recordings untouched), and stream-copies into `Fight YYYY-MM-DD HH-MM-SS.mkv`. Originals are kept by default.
- **Index (`review/`)**: Scans for finished `Fight *.mkv` files every ~4s (paused while OBS is recording), remuxes H.264/AAC into local cache without re-encoding, and stores data in `~/.local/share/eve-replay` (Linux) or `%LOCALAPPDATA%\eve-replay` (Windows).
- **Review (`web/`)**:
  - **Audio**: Track 1 = game + Discord, Track 2 = mic.
  - **Graphs & Events**: 1/5/10/30s dealt & taken DPS, Tackle (`S` Warp Scrambler, `D` Warp Disruptor, `↗` outgoing / `↙` incoming), net Capacitor Warfare (GJ/s), and per-pilot filtering.
  - **Sync**: EVE Gamelogs are 1-second precision (UTC internally, KST display). If logs drift from video, shift them in ±1s steps via **동기화** (Sync).

## Annotate a Frame

Press `B` or click **메모 추가** to pause and draw directly on the video. Draw freehand, add lines, arrows, circles, ellipses, rectangles or text, and choose from five colors. For lines and shapes, choose **실선** (solid) or **점선** (dashed) and adjust **두께** (width) from 1 to 20. The eraser removes a whole stroke, shape or text label at a time.

Click a memo on the timeline or in the **메모** tab to pause on its frame and see the drawing. Click the pencil to edit. Playback hides the drawing. **이미지 복사** copies the annotated frame to the clipboard and **PNG 저장** downloads it at the original video resolution.

Each stroke, erasure, undo and redo saves automatically. Text on the video, memo text and the fight’s **복기 메모** (review note) save as you type. Click **완료** or press `Esc` to close the editor and keep your changes.

## Shortcuts

| Key / Action | Effect |
| --- | --- |
| `Space`, `←` / `→` | Play/pause, seek ±5s |
| `Shift + ←` / `→` | Seek ±1s |
| `,` / `.` | Previous / next frame |
| `I` / `O`, `Esc` | Set loop start/end, clear loop |
| `R` | Toggle ±5s loop around playhead |
| `B` | Add a memo to the current frame |
| `Ctrl + Z` / `Ctrl + Y` or `Ctrl + Shift + Z` | Undo / redo a drawing action |
| `Esc` (editing a memo) | Cancel the current text label or close the editor |
| Click / drag timeline | Seek |
| `Shift` + drag (zoomed) | Pan visible range |

## Build from Source

**Windows x64** — requires Python 3.12+, `uv`, Node.js 24, FFmpeg/FFprobe, CMake 3.24+, and Visual Studio 2022 (Desktop development with C++ + Windows SDK):

```powershell
.\scripts\windows.cmd install --with-obs
```

- Start / stop / uninstall: `.\scripts\windows.cmd start --open`, `stop`, `remove`.
- If `%ProgramData%\obs-studio\plugins` requires elevation, run `.\scripts\windows.cmd obs` in an admin terminal first, then `.\scripts\windows.cmd install` normally.

**Linux Flatpak** — requires Python 3.12+, `uv`, Node.js 24, FFmpeg/FFprobe, CMake 3.24+, Ninja, and a C/C++17 compiler:

```sh
./scripts/install --with-obs
systemctl --user status eve-replay.service
```

- Update dashboard & Legcord only: `./scripts/install`
- Update OBS plugin only: `./obs/build-aux/install-flatpak`
- Service control: `systemctl --user start|stop|restart eve-replay`

## Configuration, Logs & Uninstall

- **Environment variables** *(set the same values when reinstalling)*: `EVE_PORT` (default `8794`), `EVE_OBS_HOME`, `EVE_OBS_PLUGINS` (Windows portable OBS), `EVE_LEGCORD_HOME`, `EVE_RECORDINGS`, `EVE_ORIGINALS`, `EVE_GAMELOGS`, `EVE_REPLAY_HOME`.
- **Logs**: `journalctl --user -u eve-replay.service` (Linux), `%LOCALAPPDATA%\eve-replay\dashboard.log` (Windows), OBS **Help → Log Files** (`[obs-fightrecorder]`).
- **Uninstall**: Close Legcord, then run `Rollback.cmd` / `.\scripts\windows.cmd remove` (Windows) or `./scripts/rollback` (Linux). Recordings, database, and the OBS plugin remain untouched; to remove the OBS plugin too, close OBS and delete its `obs-fightrecorder` folder (see [obs/README.md](obs/README.md)).

## Development & Packaging

| Directory | Role |
| --- | --- |
| [obs/](obs/README.md) | OBS Fight Recorder C/C++ plugin (based on [obs-fightrecorder 0.5.0](https://github.com/JesseSwale/obs-fightrecorder/tree/0.5.0), [LICENSE](obs/LICENSE)) |
| [legcord/](legcord/) | Legcord renderer plugin reading voice state via [Shelter Flux API](https://shelter.uwu.network/reference) |
| [review/](review/) | Python (`aiohttp` + SQLite) indexer, log parser, local server, installers |
| [web/](web/) | React + TypeScript timeline UI |

```sh
# Full check (deps, Python, web, OBS plugin build & concat test)
./scripts/check                   # Linux
.\scripts\check-windows.cmd       # Windows (set EVE_OBS_BIN to OBS bin\64bit if non-default)

# Fast checks
.venv/bin/pytest -q && .venv/bin/ruff check review tests
npm --prefix web test && npm --prefix web run build

# Release archives -> dist/
./scripts/package-linux
python scripts\package-windows.py
```

Drone categories come from [EVE Static Data Export](https://developers.eveonline.com/static-data) and item icons from [EVE Image Server](https://developers.eveonline.com/docs/services/image-server/). EVE Online and game icons © CCP Games.
