#!/usr/bin/env python3
"""One-time backfill of city / region / country on existing Wondereye map pins.

Offline: locations come from GeoNames (cities1000) through the reverse_geocoder
package, so no geocoding service is called. Formatting matches the worker
(packages/worker/src/location.ts): region is the ISO 3166-2 short code in the
US, Canada and Australia ("NJ", "SK", "NSW") and the full first-level name
elsewhere; country is the English name from Intl.DisplayNames (via node).

DRY-RUN BY DEFAULT. It reads pins from GET /api/map (or, with --source kv, a
read-only "wrangler kv key list") and prints what it would write plus the
UTF-8 byte size of each record's KV list metadata (Workers KV caps it at 1024;
the worker keeps it under 1000).

Writing needs BOTH --apply and WONDEREYE_KV_BACKFILL=apply, plus
--namespace-id. Apply mode only adds missing fields to existing mapplace:
records (idempotent: re-running skips pins that already have them).

Setup (throwaway venv):
  python3 -m venv .venv-geo && .venv-geo/bin/pip install reverse_geocoder pycountry
  .venv-geo/bin/python scripts/backfill-pin-locations.py            # dry run
"""
import argparse
import json
import math
import os
import subprocess
import sys
import unicodedata
import urllib.request

API_URL = "https://api.wondereye.app/api/map"
USER_AGENT = "Wondereye-backfill/1.0 (https://wondereye.app)"
METADATA_MAX_BYTES = 1000
LOCATION_MAX_CHARS = 64
SHORT_REGION_COUNTRIES = {"US", "CA", "AU"}
# Beyond this distance the nearest GeoNames town is not "the city" of the pin
# (remote parks, peaks, islands); keep region and country only.
CITY_MAX_KM = 25.0


def jbytes(obj):
    """Byte length of JSON.stringify(obj) in UTF-8 (no spaces, non-ASCII kept)."""
    return len(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def fit_metadata(entry):
    """Python port of fitMapMetadata in packages/worker/src/map-place.ts."""
    meta = dict(entry)
    if jbytes(meta) <= METADATA_MAX_BYTES:
        return meta
    chars = list(meta.get("snippet", ""))
    while jbytes(meta) > METADATA_MAX_BYTES and chars:
        chars = chars[: max(0, len(chars) - 50)]
        meta["snippet"] = "".join(chars).strip()
    for field in ("region", "city", "country", "at", "by"):
        if jbytes(meta) <= METADATA_MAX_BYTES:
            break
        meta.pop(field, None)
    name = list(meta["name"])
    while jbytes(meta) > METADATA_MAX_BYTES and len(name) > 1:
        name = name[: max(1, len(name) - 20)]
        meta["name"] = "".join(name)
    return meta


def clean(text):
    if not isinstance(text, str):
        return None
    t = " ".join(text.replace('"', " ").replace("\\", " ").split())
    return t[:LOCATION_MAX_CHARS].strip() or None


def fold(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower().strip()


def haversine_km(a_lat, a_lng, b_lat, b_lng):
    r = 6371.0
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp, dl = p2 - p1, math.radians(b_lng - a_lng)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def country_names(codes):
    """English names from Intl.DisplayNames, the same source the worker uses."""
    script = (
        "const d=new Intl.DisplayNames(['en'],{type:'region'});"
        "const out={};for(const c of JSON.parse(process.argv[1])){try{const n=d.of(c);if(n&&n!==c)out[c]=n;}catch{}}"
        "console.log(JSON.stringify(out));"
    )
    res = subprocess.run(["node", "-e", script, json.dumps(sorted(codes))], capture_output=True, text=True, check=True)
    return json.loads(res.stdout)


def short_region(cc, admin1):
    import pycountry

    want = fold(admin1)
    for sub in pycountry.subdivisions.get(country_code=cc) or []:
        if sub.parent_code is None and fold(sub.name) == want:
            return sub.code.split("-", 1)[1]
    return None


def resolve(pins):
    import reverse_geocoder as rg

    coords = [(p["lat"], p["lng"]) for p in pins]
    hits = rg.search(coords, mode=1, verbose=False)
    names = country_names({h["cc"] for h in hits if h.get("cc")})
    out = []
    for pin, hit in zip(pins, hits):
        cc = (hit.get("cc") or "").upper()
        km = haversine_km(pin["lat"], pin["lng"], float(hit["lat"]), float(hit["lon"]))
        admin1 = clean(hit.get("admin1"))
        region = admin1
        if cc in SHORT_REGION_COUNTRIES and admin1:
            region = short_region(cc, admin1) or admin1
        loc = {}
        city = clean(hit.get("name"))
        if city and km <= CITY_MAX_KM:
            loc["city"] = city
        if region:
            loc["region"] = region
        country = clean(names.get(cc))
        if country:
            loc["country"] = country
        out.append((loc, km, cc))
    return out


def load_from_api(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    return [p for p in data.get("landmarks", []) if isinstance(p.get("name"), str) and math.isfinite(p.get("lat", math.nan)) and math.isfinite(p.get("lng", math.nan))]


def wrangler(args):
    res = subprocess.run(["npx", "wrangler", *args], capture_output=True, text=True, cwd=os.path.join(os.path.dirname(__file__), "..", "packages", "worker"))
    if res.returncode != 0:
        raise RuntimeError(f"wrangler {' '.join(args[:3])} failed: {res.stderr.strip()[:300]}")
    return res.stdout


def load_from_kv(namespace_id):
    """Read-only: list mapplace: keys with their metadata."""
    keys = json.loads(wrangler(["kv", "key", "list", "--namespace-id", namespace_id, "--prefix", "mapplace:", "--remote"]))
    pins = []
    for k in keys:
        meta = k.get("metadata")
        if isinstance(meta, dict) and isinstance(meta.get("name"), str):
            pins.append({**meta, "_key": k["name"]})
    return pins


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", choices=["api", "kv"], default="api")
    ap.add_argument("--api-url", default=API_URL)
    ap.add_argument("--namespace-id", help="LANDMARKS_CACHE namespace id (needed for --source kv and --apply)")
    ap.add_argument("--apply", action="store_true", help="write to KV (also needs WONDEREYE_KV_BACKFILL=apply)")
    ap.add_argument("--force", action="store_true", help="re-resolve pins that already have a location")
    ap.add_argument("--out", help="write every planned record as JSON to this file")
    ap.add_argument("--samples", type=int, default=0, help="print this many sample rows")
    args = ap.parse_args()

    if args.apply:
        if os.environ.get("WONDEREYE_KV_BACKFILL") != "apply":
            sys.exit("--apply also needs WONDEREYE_KV_BACKFILL=apply in the environment. Nothing written.")
        if args.source != "kv" or not args.namespace_id:
            sys.exit("--apply needs --source kv and --namespace-id (it rewrites the exact keys it listed). Nothing written.")

    pins = load_from_kv(args.namespace_id) if args.source == "kv" else load_from_api(args.api_url)
    todo = [p for p in pins if args.force or not all(p.get(f) for f in ("city", "region", "country"))]
    resolved = resolve(todo) if todo else []

    plan, max_bytes, over, no_city = [], 0, 0, 0
    for pin, (loc, km, cc) in zip(todo, resolved):
        record = {k: v for k, v in pin.items() if not k.startswith("_")}
        record.update(loc)
        sized = dict(record)
        # /api/map strips "at"; count a date on explorer pins so the size is not understated.
        if sized.get("by") and "at" not in sized:
            sized["at"] = "2026-01-01"
        raw = jbytes(sized)
        fitted = fit_metadata(sized)
        fb = jbytes(fitted)
        max_bytes = max(max_bytes, fb)
        over += fb > METADATA_MAX_BYTES
        no_city += "city" not in loc
        lost = [f for f in ("city", "region", "country") if f in loc and f not in fitted]
        plan.append({"key": pin.get("_key"), "name": record["name"], "lat": record["lat"], "lng": record["lng"], "cc": cc,
                     "km_to_town": round(km, 1), **loc, "raw_bytes": raw, "metadata_bytes": fb, "snippet_trimmed": fitted.get("snippet") != sized.get("snippet"), "location_dropped": lost})

    summary = {
        "mode": "apply" if args.apply else "dry-run",
        "pins_read": len(pins),
        "pins_to_update": len(todo),
        "with_city": len(todo) - no_city,
        "with_region": sum(1 for p in plan if p.get("region")),
        "with_country": sum(1 for p in plan if p.get("country")),
        "max_metadata_bytes": max_bytes,
        "max_raw_bytes": max((p["raw_bytes"] for p in plan), default=0),
        "records_over_limit": over,
        "snippet_trimmed": sum(p["snippet_trimmed"] for p in plan),
        "location_dropped": sum(1 for p in plan if p["location_dropped"]),
    }
    print(json.dumps(summary, indent=2))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(plan, f, ensure_ascii=False, indent=1)
    for row in plan[: args.samples]:
        print(json.dumps({k: row.get(k) for k in ("name", "city", "region", "country", "km_to_town", "metadata_bytes")}, ensure_ascii=False))

    if not args.apply:
        print("Dry run: nothing was written.", file=sys.stderr)
        return

    for pin, (loc, _km, _cc) in zip(todo, resolved):
        key = pin["_key"]
        value = json.loads(wrangler(["kv", "key", "get", key, "--namespace-id", args.namespace_id, "--remote"]))
        for field, v in loc.items():
            if args.force or not value.get(field):
                value[field] = v
        meta = fit_metadata(value)
        if jbytes(meta) > 1024:
            print(f"skip {key}: metadata still {jbytes(meta)} bytes", file=sys.stderr)
            continue
        wrangler(["kv", "key", "put", key, json.dumps(value, ensure_ascii=False, separators=(",", ":")),
                  "--metadata", json.dumps(meta, ensure_ascii=False, separators=(",", ":")),
                  "--namespace-id", args.namespace_id, "--remote"])
    print(f"Applied to {len(todo)} keys. /api/map picks the change up when map-cache:v3 expires (1 hour).", file=sys.stderr)


if __name__ == "__main__":
    main()
