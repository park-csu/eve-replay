# obs-fightrecorder

[Fight Recorder](https://github.com/JesseSwale/obs-fightrecorder) watches EVE Online game logs and records combat in OBS Studio. It saves the replay leading into a fight, starts a recording, and stops it 120 seconds after the last combat event by default.

For the recorder, Legcord plugin and dashboard together, follow the [EVE Replay installation guide](../README.md#설치와-시작). Run the standalone commands below from the `obs/` directory.

## Linux with OBS Flatpak

The native Linux plugin has been tested with OBS Studio 33.0.3 on Fedora and EVE running through Steam Proton.

1. Set up an OBS scene with the screen and audio you want to record. Enable **Settings → Output → Replay Buffer** and choose a recording folder. MKV works with multiple audio tracks.
2. With CMake 3.24+, Ninja, and a C++17 compiler installed, run `./build-aux/install-flatpak`. The script builds against your installed OBS Flatpak and runs tests inside it before replacing the plugin.
3. Restart OBS and open **Tools → Fight Recorder**. Check the game log folder, the number of recent logs and the replay buffer status.

The plugin looks for Steam app 8500 in the standard Proton locations, then checks Documents and Wine. For a custom Steam library, browse to `steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents/EVE/logs/Gamelogs`. OBS needs read access to this folder and write access to the recording folder.

**Always on** starts the replay buffer when OBS loads. **Start and stop with EVE clients** checks for the current user's `exefile.exe` every 30 seconds. In Flatpak this runs `pgrep` through `flatpak-spawn --host`. After five minutes without a client, the plugin stops its own buffer. Neither mode changes what the OBS scene captures.

Settings are saved under `~/.var/app/com.obsproject.Studio/config/obs-studio/plugin_config/obs-fightrecorder/`. To uninstall, close OBS and remove only `~/.var/app/com.obsproject.Studio/config/obs-studio/plugins/obs-fightrecorder/`. Rebuild after an incompatible OBS or Qt upgrade.

### Recording behavior

- The Linux plugin starts at the end of existing logs. It processes new text in recent `.txt` files across clients, including the first write to a new file. The English triggers are `combat` and `has applied bonuses to`. Each match resets the grace period.
- A manual recording stays under your control. If the buffer is unavailable, Fight Recorder can still start the main recording.
- OBS writes the replay and recording to its configured folder. **Merge replay and recording** creates `Fight <recording filename>` there unless you choose another output folder.
- With a shared encoder, the plugin waits for the first recorded frame before saving the replay, then uses matching video packets to remove overlap. Available pre-combat footage depends on the buffer length, memory limit and keyframe interval.
- FFmpeg and ffprobe run in the background. The plugin checks the merged streams and duration before publishing the file. Original clips are kept by default. Optional cleanup also checks packet counts and file identities. A failed merge leaves the originals intact. Look for `[obs-fightrecorder]` in **Help → Log Files**.

### Linux tests

Run `./build-aux/install-flatpak --build-only` to build and test log handling, recording state and merging without installing the plugin. For a separate end-to-end test, run `python3 tests/flatpak-smoke.py` after building. It needs Sway, Python 3, FFmpeg and ffprobe. It uses a temporary profile, synthetic scene and headless compositor. Pass `--encoder qsv --grace 120` to test Intel Quick Sync with the default grace period.

## Windows

Enable the replay buffer in OBS. Download the [Windows release](https://github.com/JesseSwale/obs-fightrecorder/releases), extract it, and copy `obs-plugins/64bit/obs-fightrecorder.dll` into `C:\Program Files\obs-studio\obs-plugins\64bit` for a default installation. The default game log folder is `C:\Users\<user>\Documents\EVE\logs\Gamelogs`.

To build on Windows, follow the [OBS plugin template quick start](https://github.com/obsproject/obs-plugintemplate/wiki/Quick-Start-Guide#windows) with Visual Studio 2022.
