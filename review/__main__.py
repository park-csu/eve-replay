import argparse
import asyncio
import logging
import os
import signal

from aiohttp import web

from .config import WINDOWS, Config
from .server import Dashboard


async def serve(service, tailscale, wait_for_stop=None):
    runner = web.AppRunner(service.app(), access_log=None, shutdown_timeout=3)
    await runner.setup()
    tail = None
    try:
        await web.TCPSite(runner, "127.0.0.1", service.cfg.port).start()
        logging.info("http://127.0.0.1:%d", service.cfg.port)
        if tailscale:
            tail = asyncio.create_task(service.access.monitor(runner))
        if wait_for_stop:
            await wait_for_stop()
        else:
            stop = asyncio.Event()
            if not WINDOWS:
                for sig in (signal.SIGINT, signal.SIGTERM):
                    asyncio.get_running_loop().add_signal_handler(sig, stop.set)
            # Windows ProactorEventLoop relies on asyncio.run's Ctrl+C cancellation.
            await stop.wait()
    finally:
        if tail:
            tail.cancel()
            await asyncio.gather(tail, return_exceptions=True)
        await service.access.close()
        await runner.cleanup()


def main():
    parser = argparse.ArgumentParser(description="EVE Replay")
    parser.add_argument(
        "--tailscale", action="store_true", help="Enable owner-only Tailscale access"
    )
    parser.add_argument("--index", action="store_true", help="Refresh the library and exit")
    args = parser.parse_args()
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    service = Dashboard(Config.load())
    if args.index:
        imported, changed = service.index.scan(force=True)
        print(f"{len(imported)} fights updated, {changed} logs changed")
        if service.index.errors:
            raise SystemExit(", ".join(service.index.errors.values()))
    else:
        try:
            asyncio.run(serve(service, args.tailscale))
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
