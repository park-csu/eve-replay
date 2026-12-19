# EVE Replay

Single-user local (`127.0.0.1`) EVE Online combat reviewer (Linux Flatpak + Windows x64).

## Behavior
- Treat EVE as a 1 Hz (1-second tick) game: sync by simple duration math and manual offset. Never add sub-second heuristics, packet-hash matching, or suspend/clock-drift tracking.
- Assume a trusted single-user loopback environment (`127.0.0.1`): never add remote access (Tailscale), local auth/key handshakes, voice-channel consent gates, server-grade HTTP hardening, or symlink/TOCTOU/installer-collision guards.
- Record voice speaker intervals automatically whenever Legcord is connected to a voice channel.
- Delete unnecessary code instead of adding flags, guards, or abstractions for unlikely edge cases. Do not write defensive audit-style comments.
- Keep `obs/` shared C recording/merge flow, Windows/Linux install and packaging scripts, and compatibility with existing `review.sqlite3` files intact.
- Carry reversible implementation and bug-fix tasks through to verification without stopping to ask; only pause for destructive actions or genuine ambiguity.

## Verify Only What Changed
- `review/`, `tests/`: `.venv/bin/pytest -q && .venv/bin/ruff check review tests`
- `web/`: `npm --prefix web test && npm --prefix web run build`
- `obs/` or packaging/scripts: `./scripts/check` (Linux) / `.\scripts\check-windows.cmd` (Windows)
