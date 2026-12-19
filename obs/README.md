# OBS Fight Recorder

This Windows and Linux port uses [Jesse Swale's 0.5.0 recording flow](https://github.com/JesseSwale/obs-fightrecorder/tree/0.5.0). The original sources are available in Git under `obs/0.5.0`. For the full installation including Legcord and the dashboard, see [EVE Replay](../README.md#설치와-시작). Run standalone build commands below from `obs/`.

## Recording and merging

Configure a scene in OBS Studio 33 and enable **Settings → Output → Replay Buffer**. For dashboard playback, use MKV with H.264 video and AAC audio. After restarting OBS, open **Tools → Fight Recorder** to check the game logs folder and buffer status.

- Both platforms watch new text in English EVE Gamelogs. The triggers are `combat` and `has applied bonuses to`. A match starts a recording and immediately saves the active replay buffer. Each match resets the stop timer, which defaults to 120 seconds.
- A manual recording stays under your control. If the buffer is unavailable, the plugin can still start a recording. **Always on** starts the buffer when OBS loads. Client mode checks for EVE every 30 seconds and stops the plugin's own buffer after five minutes without a client.
- Both platforms compile [plugin-main.c](src/plugin-main.c) and [concat.c](src/concat.c). OBS's FFmpeg libraries copy all replay packets followed by all recording packets. Each stream uses the original independent maximum PTS and DTS plus one tick. No encoder-frame wait, overlap trimming, or transcoding is applied. The available replay depends on keyframes, duration and memory limits.
- The original code added the offset to missing DTS values at the start of some H.264 MKVs. FFmpeg could reject those packets. The shared version supplies the stream's DTS offset for those initial packets when the muxer accepts equal timestamps. A failed write aborts the merge.
- **Merge replay and recording** creates `Fight <recording filename>` in the recording folder or the configured output folder. The worker publishes a finished file without overwriting an existing result. Keep original clips enabled until you have tested your setup. Optional deletion requires matching packet counts and unchanged source files. On failure, check `[obs-fightrecorder]` in **Help → Log Files**.

## Linux with OBS Flatpak

Install a C/C++17 toolchain, CMake 3.24+ and Ninja. Run `./build-aux/install-flatpak` to build against the installed Flatpak's OBS, Qt 6 and FFmpeg libraries. The script tests the log watcher and recording callbacks before replacing the module. Use `--build-only` to skip installation.

The plugin searches the Steam Proton prefixes for app 8500, then Documents and Wine. For custom libraries, select `steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents/EVE/logs/Gamelogs`. Grant the Flatpak read access to the game logs and write access to the output directory. Client mode uses `pgrep` on the host through `flatpak-spawn --host` to find `exefile.exe`.

For a packet comparison, run `python3 tests/concat.py build_flatpak/fightrecorder-concat-test --flatpak`. Run `python3 tests/flatpak-smoke.py` for a headless OBS recording with a temporary profile and synthetic scene. It requires Sway, FFmpeg and FFprobe. Pass `--encoder qsv --grace 120` to test Intel Quick Sync with the default timer.

To remove the plugin, close OBS and remove only `~/.var/app/com.obsproject.Studio/config/obs-studio/plugins/obs-fightrecorder/`. Plugin preferences remain under `plugin_config/obs-fightrecorder/`.

## Windows x64

Use the EVE Replay ZIP or build with Visual Studio 2022, the Desktop development with C++ workload, Windows SDK 10.0.20348 or newer and CMake 3.24+. CMake downloads the pinned OBS 33.0.3 headers and matching OBS dependencies and checks their SHA-256 hashes. The import definitions refer to the DLLs that ship with OBS. The plugin needs no separate FFmpeg executables.

```powershell
cmake --preset windows-x64
cmake --build --preset windows-x64 --parallel
cmake --install build_x64 --config RelWithDebInfo --prefix build_x64/stage
```

Close OBS and copy the complete `build_x64\stage\obs-fightrecorder` directory into `%ProgramData%\obs-studio\plugins`. Portable installations use the `plugins` directory next to `bin`. Follow the [OBS 33 plugin layout](https://obsproject.com/kb/legacy-plugin-developer-info). Avoid installing two copies of the same module. To remove it, close OBS and remove only the plugin directory you installed.

The default game log directory is `EVE\logs\Gamelogs` under the user's Windows Documents folder. Client mode checks for visible `EVE - ` windows. Regular installations store plugin preferences under `%APPDATA%\obs-studio\plugin_config\obs-fightrecorder`. Run `..\scripts\check-windows.cmd` in a source checkout to check DLL loading, game logs, recording order, packet copying and the dashboard.
