import { cleanSnippet } from './grok';
import { slugify } from './lang';
import { GEOCODE_SPACING_MS, pickLocation, type Geocoder, type PlaceLocation } from './location';

/** Workers KV rejects list metadata over 1024 bytes; keep a margin. */
export const MAP_METADATA_MAX_BYTES = 1000;

export interface MapPlace extends PlaceLocation {
  name: string;
  type: string;
  lat: number;
  lng: number;
  snippet: string;
  /** Anonymous first-discoverer label, e.g. "Explorer #1234" (new records only). */
  by?: string;
  /** ISO date of first discovery (new records only). */
  at?: string;
}

/** A newly discovered landmark; `city` may carry an OpenStreetMap addr:city hint. */
export interface NewPlaceInput {
  name: string;
  type: string;
  lat: number;
  lng: number;
  snippet: string;
  city?: string;
}

/** Strict format for the anonymous explorer label sent by the glasses app. */
const EXPLORER_LABEL_RE = /^Explorer #\d{4}$/;

export function parseExplorer(value: unknown): string | undefined {
  return typeof value === 'string' && EXPLORER_LABEL_RE.test(value) ? value : undefined;
}

// Permanent map record — no TTL, survives 90-day cache resets.
// Keyed by slug + rounded coordinates so same-named places worldwide
// (City Hall, Trinity Church, …) get distinct records instead of
// overwriting each other.
export function mapPlaceKey(name: string, lat: number, lng: number): string {
  return `mapplace:${slugify(name)}:${lat.toFixed(3)}:${lng.toFixed(3)}`;
}

export function metadataBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Shrinks a record until its UTF-8 JSON fits MAP_METADATA_MAX_BYTES: the
 * snippet is trimmed first, then optional fields are dropped (region, city,
 * country, at, by), and only then is the name cut.
 */
export function fitMapMetadata(entry: MapPlace): MapPlace {
  const meta: MapPlace = { ...entry };
  if (metadataBytes(meta) <= MAP_METADATA_MAX_BYTES) return meta;
  let chars = Array.from(meta.snippet);
  while (metadataBytes(meta) > MAP_METADATA_MAX_BYTES && chars.length > 0) {
    chars = chars.slice(0, Math.max(0, chars.length - 50));
    meta.snippet = chars.join('').trim();
  }
  for (const field of ['region', 'city', 'country', 'at', 'by'] as const) {
    if (metadataBytes(meta) <= MAP_METADATA_MAX_BYTES) break;
    delete meta[field];
  }
  let name = Array.from(meta.name);
  while (metadataBytes(meta) > MAP_METADATA_MAX_BYTES && name.length > 1) {
    name = name.slice(0, Math.max(1, name.length - 20));
    meta.name = name.join('');
  }
  return meta;
}

/** Whitelisted public shape of a record (what /api/map returns). */
export function toPublicPlace(e: any): MapPlace | null {
  if (!e || typeof e.name !== 'string' || !e.name || !Number.isFinite(e.lat) || !Number.isFinite(e.lng)) return null;
  const place: MapPlace = { name: e.name, type: e.type, lat: e.lat, lng: e.lng, snippet: cleanSnippet(e.snippet || '') };
  const by = parseExplorer(e.by);
  if (by) place.by = by;
  return { ...place, ...pickLocation(e) };
}

// Write a permanent map record. The full record is duplicated into KV list
// metadata (size-capped by fitMapMetadata) so /api/map can aggregate from
// list() pages alone, with no per-key get().
export function putMapPlace(kv: KVNamespace, lm: MapPlace): Promise<void> {
  if (!Number.isFinite(lm.lat) || !Number.isFinite(lm.lng)) return Promise.resolve();
  const entry: MapPlace = { name: lm.name, type: lm.type, lat: lm.lat, lng: lm.lng, snippet: cleanSnippet(lm.snippet || '') };
  const by = parseExplorer(lm.by);
  if (by) entry.by = by;
  if (typeof lm.at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lm.at)) entry.at = lm.at;
  Object.assign(entry, pickLocation(lm));
  return kv.put(mapPlaceKey(lm.name, lm.lat, lm.lng), JSON.stringify(entry), { metadata: fitMapMetadata(entry) });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * First-discovery writes, one place at a time: only creates a mapplace:
 * record when none exists, stamping the anonymous explorer label, the date,
 * and a reverse-geocoded location. Lookups are spaced so one request never
 * sends Nominatim more than one call per second. A failed lookup stores the
 * pin without a location (falling back to the OSM addr:city hint); a failure
 * on one pin never skips the others. Existing records are never overwritten.
 */
export async function recordNewPlaces(
  kv: KVNamespace,
  places: NewPlaceInput[],
  by: string | undefined,
  geocode?: Geocoder,
  spacingMs = GEOCODE_SPACING_MS,
): Promise<void> {
  let lastLookup = 0;
  for (const lm of places) {
    try {
      if (!Number.isFinite(lm.lat) || !Number.isFinite(lm.lng)) continue;
      if ((await kv.get(mapPlaceKey(lm.name, lm.lat, lm.lng))) !== null) continue;
      let loc: PlaceLocation = {};
      if (geocode) {
        const wait = lastLookup + spacingMs - Date.now();
        if (lastLookup && wait > 0) await sleep(wait);
        lastLookup = Date.now();
        loc = (await geocode(lm.lat, lm.lng).catch(() => null)) ?? {};
      }
      if (!loc.city && lm.city) loc = { ...loc, city: lm.city };
      const place: MapPlace = { name: lm.name, type: lm.type, lat: lm.lat, lng: lm.lng, snippet: lm.snippet, ...pickLocation(loc) };
      if (by) {
        place.by = by;
        place.at = new Date().toISOString().slice(0, 10);
      }
      await putMapPlace(kv, place);
    } catch {
      /* one bad pin never blocks the rest */
    }
  }
}
