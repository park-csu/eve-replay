# OBS Fight Recorder

Windows and Linux port based on [Jesse Swale's obs-fightrecorder 0.5.0](https://github.com/JesseSwale/obs-fightrecorder/tree/0.5.0) (original history tagged `obs/0.5.0`). For the full EVE Replay install including Legcord and the dashboard, see [README.md](../README.md#quick-start). Run the build commands below from `obs/`.

## Recording and merging

In OBS Studio 33, configure a scene, set recording format to **MKV** (H.264 + AAC for dashboard playback), and enable **Settings → Output → Replay Buffer**. After restarting OBS, check **Tools → Fight Recorder**.

- Watches English EVE Gamelogs for `combat` or `has applied bonuses to`. A match starts recording, saves the replay buffer, and resets the stop timer (default 120s). Manual recordings are left untouched.
- **Always on** starts the replay buffer on OBS launch; client mode polls for EVE every 30s and stops the plugin-started buffer after 5 minutes without a client.
- Both platforms share [plugin-main.c](src/plugin-main.c) and [concat.c](src/concat.c). Packets from the replay and recording are stream-copied in order without transcoding or overlap trimming, offsetting each stream by its max PTS/DTS + 1 tick (with fallback DTS handling for initial H.264 MKV packets lacking DTS).
- **Merge replay and recording** writes `Fight <recording filename>` without overwriting existing files. The plugin keeps the originals by default. If you enable deletion, it reopens the result and compares the decoder headers, packet counts and SHA-256 hashes of the ordered packet payloads for every track. It checks that the input files have not changed before removal.
- Disable automatic file splitting in OBS for a single merged fight. If OBS changes recording paths during a fight or the tracks have incompatible decoder settings, the plugin skips the merge and keeps all clips. Check `[obs-fightrecorder]` in **Help → Log Files** on errors.

## Linux with OBS Flatpak

Requires a C/C++17 toolchain, CMake 3.24+, and Ninja.

```sh
./build-aux/install-flatpak            # build, test, and install
./build-aux/install-flatpak --build-only
```

- Searches Steam Proton prefixes (app 8500), then Documents and Wine. For custom Steam libraries, point to `steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents/EVE/logs/Gamelogs`. Grant the OBS Flatpak read access to the logs and write access to the output directory.
- Client mode checks for `exefile.exe` via `flatpak-spawn --host pgrep`.
- Tests:
  - `python3 tests/concat.py build_flatpak/fightrecorder-concat-test --flatpak`
  - `python3 tests/flatpak-smoke.py` (requires Sway, FFmpeg, FFprobe; supports `--encoder qsv --grace 120`)
- To uninstall, close OBS and remove `~/.var/app/com.obsproject.Studio/config/obs-studio/plugins/obs-fightrecorder/`. Preferences remain in `plugin_config/obs-fightrecorder/`.

## Windows x64

Requires Visual Studio 2022 (Desktop development with C++), Windows SDK 10.0.20348+, and CMake 3.24+. CMake fetches and verifies the pinned OBS 33.0.3 headers and dependencies; no separate FFmpeg binaries are needed.

```powershell
cmake --preset windows-x64
cmake --build --preset windows-x64 --parallel
cmake --install build_x64 --config RelWithDebInfo --prefix build_x64/stage
```

- Close OBS and copy `build_x64\stage\obs-fightrecorder` to `%ProgramData%\obs-studio\plugins` (or `plugins` next to `bin` for portable OBS; see the [OBS 33 plugin layout](https://obsproject.com/kb/legacy-plugin-developer-info)). Avoid duplicate copies.
- Default game log path: `Documents\EVE\logs\Gamelogs`. Client mode checks for visible `EVE - ` windows. Preferences are stored in `%APPDATA%\obs-studio\plugin_config\obs-fightrecorder`.
- Run `..\scripts\check-windows.cmd` to verify DLL loading, log watching, recording, merging, and the dashboard.
- To uninstall, close OBS and remove the installed `obs-fightrecorder` folder.
