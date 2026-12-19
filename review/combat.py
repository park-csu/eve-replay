"""Parse English EVE Gamelogs. Keep the original text when the format is ambiguous."""

import calendar
import html
import re
from dataclasses import dataclass
from datetime import datetime

LINE = re.compile(r"^\[\s*(\d{4}\.\d\d\.\d\d \d\d:\d\d:\d\d)\s*\]\s*\(([^)]+)\)\s*(.+)")
TAG = re.compile(r"</?(?:color|font|b|i|u|url|a|localized|hint|br|size)(?:[\s=][^>]*)?>", re.I)
SHIP = re.compile(r"(?P<name>.+?)\[(?P<corp>[^\]]*)\]\((?P<ship>[^()]+)\)$")
DAMAGE = re.compile(r"^([\d,]+) (to|from) (.+)$", re.I)
MISS = re.compile(r"^(.+?) misses (.+?) completely(?: - (.+))?[.!]?$", re.I)
WARP = re.compile(r"^Warp (disruption|scramble) attempt from (.+?) to (.+?)[!.]?$", re.I)
ENERGY = re.compile(
    r"^[+-]?[\d,]+(?:\.\d+)? GJ energy (?:neutralized|drained)(?: (by|from|to))? (.+)$", re.I
)
SUPPORT = re.compile(
    r"^[\d,]+ remote (?:armor repaired|shield boosted|capacitor transmitted) (to|by) (.+)$", re.I
)
RICH_ENTITY = re.compile(
    r"<font size=[\"']?14[\"']?>\s*(.*?)</font>(?:\s*<font size=[\"']?12[\"']?>(.*?)</font>)?", re.I
)


def clean(raw: str) -> str:
    return " ".join(html.unescape(TAG.sub("", raw)).split())


@dataclass
class Event:
    utc: int
    observer: str | None
    kind: str
    text: str
    amount: int | None = None
    source: str | None = None
    target: str | None = None
    source_ship: str | None = None
    target_ship: str | None = None
    module: str | None = None
    hit: str | None = None
    system: str | None = None


def entity(name: str, raw: str, observer: str | None):
    if name.lower() == "you":
        return observer, None
    match = SHIP.fullmatch(name)
    if match:
        return match["name"], match["ship"]
    # EVE marks hull and pilot with separate font sizes. Never guess where to
    # split plain multiword names or pass off a hull-only contact as a pilot.
    for hull, pilot in RICH_ENTITY.findall(raw):
        hull, pilot = clean(hull), clean(pilot)
        if name == f"{hull} {pilot}".strip():
            return pilot or None, hull or None
    return name or None, None


def parse_line(line: str, observer: str | None, system: str | None = None) -> Event | None:
    m = LINE.match(line)
    if not m:
        return None
    stamp, channel, raw = m.groups()
    if channel.lower() != "combat" and "has applied bonuses to" not in raw.lower():
        return None
    try:
        utc = calendar.timegm(datetime.strptime(stamp, "%Y.%m.%d %H:%M:%S").timetuple()) * 1000
    except ValueError:
        return None
    text = clean(raw)
    e = Event(utc, observer, "other", text, system=system)
    if m := DAMAGE.match(text):
        pieces = m[3].rsplit(" - ", 2)
        # Names may contain " - ". An explicit [corp](hull) disambiguates them.
        if boundary := re.match(r"^(.+?\[[^\]]*\]\([^)]+\)) - (.*)$", m[3]):
            pieces = [boundary[1], *boundary[2].rsplit(" - ", 1)]
        e.kind = "dealt" if m[2].lower() == "to" else "taken"
        if m[1].replace(",", "").isdigit():
            e.amount = int(m[1].replace(",", ""))
        if len(pieces) == 3:
            e.module = pieces[1]
        if len(pieces) > 1:
            e.hit = pieces[-1]
        contact, hull = entity(pieces[0], raw, observer)
        if e.kind == "dealt":
            e.source, e.target, e.target_ship = observer, contact, hull
        else:
            e.source, e.source_ship, e.target = contact, hull, observer
    elif m := MISS.match(text):
        e.kind, e.module = "miss", m[3]
        if m[1].startswith("Your "):
            e.source = observer
            e.module = e.module or m[1].removeprefix("Your ").removeprefix("group of ")
        else:
            owner = m[1].partition(" belonging to ")
            if owner[2]:
                e.module = e.module or owner[0]
            e.source, e.source_ship = entity(owner[2] or owner[0], raw, observer)
        e.target, e.target_ship = entity(m[2], raw, observer)
    elif m := WARP.match(text):
        e.kind = "warp" if m[1].lower() == "disruption" else "scramble"
        e.source, e.source_ship = entity(m[2], raw, observer)
        e.target, e.target_ship = entity(m[3], raw, observer)
    elif m := ENERGY.match(text) or SUPPORT.match(text):
        e.kind = "energy" if m.re is ENERGY else "support"
        person, sep, module = m[2].rpartition(" - ")
        e.module = module if sep else None
        contact, hull = entity(person if sep else m[2], raw, observer)
        direction = (m[1] or "").lower()
        if direction in ("by", "from"):
            e.source, e.source_ship, e.target = contact, hull, observer
        elif direction == "to" or "energy neutralized" in text.lower():
            e.source, e.target, e.target_ship = observer, contact, hull
    elif "has applied bonuses to" in text:
        e.kind = "bonus"
    elif "jammed by " in text:
        e.kind = "jam"
        contact, _, module = text.split("jammed by ", 1)[1].partition(" - ")
        e.source, e.source_ship = entity(contact, raw, observer)
        e.target, e.module = observer, module or None
    return e


def read_events(lines, observer=None, system=None):
    for line in lines:
        if line.lstrip().startswith("Listener:"):
            observer = line.partition(":")[2].strip() or None
            system = None
        elif " (None) Jumping from " in line:
            system = line.strip().rsplit(" to ", 1)[-1] if " to " in line else None
        elif " (None) Undocking from " in line:
            match = re.search(r" to (.+?) solar system\.", line)
            system = match[1] if match else None
        elif " (None) Docking" in line:
            system = None
        elif "(combat)" in line.lower() or "has applied bonuses to" in line.lower():
            if event := parse_line(line, observer, system):
                yield event
