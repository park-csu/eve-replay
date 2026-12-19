"""Trust socket peers and the local tailscaled socket or named pipe, never proxy headers."""

import asyncio
import ipaddress
import logging
import socket

import aiohttp
from aiohttp import web

from .config import WINDOWS

logger = logging.getLogger(__name__)
PIPE = r"\\.\pipe\ProtectedPrefix\Administrators\Tailscale\tailscaled"
SOCKET = "/run/tailscale/tailscaled.sock"
TAIL_NETS = (ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48"))


def is_tail(ip):
    return any(ip in prefix for prefix in TAIL_NETS)


def is_owner(reply, ip, owner):
    try:
        node = reply["Node"]
        return bool(
            owner
            and node["User"] == reply["UserProfile"]["ID"] == owner
            and not node.get("Tags")
            and not node.get("ShareeNode")
            and node.get("MachineAuthorized") is True
            and any(
                ipaddress.ip_network(address).num_addresses == 1
                and ip in ipaddress.ip_network(address)
                for address in node["Addresses"]
            )
        )
    except (KeyError, TypeError, ValueError):
        return False


def bound_socket(ip, port, device):
    # Bind only to the verified address. Linux also restricts the inbound device.
    if not is_tail(ipaddress.ip_address(ip)):
        raise ValueError("Expected a Tailscale address")
    sock = socket.socket(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM)
    try:
        if ":" in ip:
            sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        if WINDOWS:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, device.encode() + b"\0")
        sock.bind((ip, port))
        return sock
    except BaseException:
        sock.close()
        raise


def pin_owner(path, owner):
    if path.exists():
        if path.read_text().strip() != str(owner):
            raise ValueError("Tailscale 소유 계정 변경 감지")
    else:
        with path.open("x") as stream:
            stream.write(f"{owner}\n")


class Access:
    def __init__(self, cfg):
        self.cfg = cfg
        self.hosts = {"localhost", "127.0.0.1", "::1"}
        self.owner = None
        self.addresses = set()
        self.url = None
        self.error = None
        self.client = None
        self.sites = []

    async def api(self, name, **params):
        if self.client is None:
            connector = (
                aiohttp.NamedPipeConnector(path=PIPE)
                if WINDOWS
                else aiohttp.UnixConnector(path=SOCKET)
            )
            self.client = aiohttp.ClientSession(
                connector=connector, timeout=aiohttp.ClientTimeout(total=2)
            )
        async with self.client.get(
            f"http://local-tailscaled.sock/localapi/v0/{name}", params=params, allow_redirects=False
        ) as r:
            r.raise_for_status()
            return await r.json(content_type=None)

    async def who(self, remote, port):
        if remote is None:
            return False
        try:
            ip = ipaddress.ip_address(remote)
            if ip in (ipaddress.ip_address("127.0.0.1"), ipaddress.ip_address("::1")):
                return True
            if not is_tail(ip) or not self.owner or not self.addresses:
                return False
            addr = f"[{remote}]:{port}" if ip.version == 6 else f"{remote}:{port}"
            return is_owner(await self.api("whois", addr=addr), ip, self.owner)
        except (aiohttp.ClientError, ValueError, OSError, TimeoutError):
            return False

    async def check(self, request):
        peer = request.transport.get_extra_info("peername") if request.transport else None
        if not peer or not await self.who(*peer[:2]):
            raise web.HTTPForbidden()
        try:
            host = request.url.host
        except ValueError:
            raise web.HTTPBadRequest() from None
        if host not in self.hosts:
            raise web.HTTPForbidden()
        origin = request.headers.get("Origin")
        if request.path == "/bridge":
            if peer[0] != "127.0.0.1" or host != "127.0.0.1" or origin != "https://discord.com":
                raise web.HTTPForbidden()
            return
        navigation = (
            request.method == "GET"
            and request.path == "/"
            and not origin
            and request.headers.get("Sec-Fetch-Mode") == "navigate"
            and request.headers.get("Sec-Fetch-Dest") == "document"
        )
        if origin and origin != f"http://{request.host}":
            raise web.HTTPForbidden()
        if not navigation and request.headers.get("Sec-Fetch-Site") == "cross-site":
            raise web.HTTPForbidden()
        if request.method not in {"GET", "HEAD"} and request.headers.get("X-Eve-Replay") != "1":
            raise web.HTTPForbidden()

    async def bind_tail(self, runner):
        data = await self.api("status", peers="false")
        local = data["Self"]
        owner = local["UserID"]
        if data["BackendState"] != "Running" or not owner or local.get("Tags"):
            raise ValueError("사용자 계정으로 연결된 Tailscale이 필요합니다.")
        ips = [ip for ip in data["TailscaleIPs"] if is_tail(ipaddress.ip_address(ip))]
        if not ips:
            raise ValueError("Tailscale 주소가 없습니다.")
        self.owner = owner
        self.addresses = set(ips)
        if not await self.who(ips[0], 0):
            self.addresses.clear()
            raise ValueError("Tailscale 기기 소유자를 검증할 수 없습니다.")
        await asyncio.to_thread(pin_owner, self.cfg.state / "tailscale-owner", owner)
        for ip in ips:
            for interface in (None,) if WINDOWS else ("tailscale0", "lo"):
                sock = bound_socket(ip, self.cfg.port, interface)
                site = web.SockSite(runner, sock)
                try:
                    await site.start()
                except BaseException:
                    sock.close()
                    raise
                self.sites.append(site)
        domain = local["DNSName"].rstrip(".").lower()
        self.hosts.update([*ips, domain, domain.split(".")[0]])
        self.url = f"http://{domain}:{self.cfg.port}"
        self.error = None
        logger.info("Tailscale: %s", self.url)

    async def unbind(self):
        self.addresses.clear()
        self.url = None
        for site in self.sites:
            await site.stop()
        self.sites.clear()

    async def monitor(self, runner):
        while True:
            try:
                if not self.sites:
                    await self.bind_tail(runner)
                else:
                    data = await self.api("status", peers="false")
                    if (
                        data.get("BackendState") != "Running"
                        or set(data["TailscaleIPs"]) != self.addresses
                        or data["Self"]["UserID"] != self.owner
                        or data["Self"].get("Tags")
                    ):
                        await self.unbind()
            except (
                ValueError,
                aiohttp.ClientError,
                OSError,
                KeyError,
                TypeError,
                TimeoutError,
            ) as err:
                await self.unbind()
                error = (
                    str(err)
                    if isinstance(err, ValueError)
                    else "Tailscale 연결 또는 포트를 확인하세요."
                )
                if self.error != error:
                    logger.warning("Tailscale disabled: %s", err)
                self.error = error
            await asyncio.sleep(30)

    async def close(self):
        await self.unbind()
        if self.client:
            await self.client.close()
