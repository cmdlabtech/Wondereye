import { USER_AGENT } from './geo';

/** Display location for a public map pin. Every field is optional. */
export interface PlaceLocation {
  city?: string;
  region?: string;
  country?: string;
}

export type Geocoder = (lat: number, lng: number) => Promise<PlaceLocation | null>;

export const LOCATION_FIELDS = ['city', 'region', 'country'] as const;
export const LOCATION_MAX_CHARS = 64;

// Countries whose first-level subdivisions read best as their ISO 3166-2 short
// code ("NY", "ON", "NSW"). Everywhere else the full name is shown.
const SHORT_REGION_COUNTRIES = new Set(['US', 'CA', 'AU']);

// Public Nominatim usage policy (https://operations.osmfoundation.org/policies/nominatim/):
// at most 1 request per second in total, an identifying User-Agent, results
// cached on our side (each pin is looked up once and stored permanently), and
// the service must be switchable without a software update (REVERSE_GEOCODE_URL).
export const NOMINATIM_REVERSE_URL = 'https://nominatim.openstreetmap.org/reverse';
export const GEOCODE_TIMEOUT_MS = 2_500;
export const GEOCODE_SPACING_MS = 1_100;

const countryNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

/** English country name for an ISO 3166-1 alpha-2 code ("US" -> "United States"). */
export function countryName(code: string): string | undefined {
  const cc = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return undefined;
  try {
    const name = countryNames?.of(cc);
    return name && name !== cc ? name : undefined;
  } catch {
    return undefined;
  }
}

export function cleanLocationText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f"\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return Array.from(text).slice(0, LOCATION_MAX_CHARS).join('').trim() || undefined;
}

/** Copies only valid, cleaned city/region/country strings from an untrusted record. */
export function pickLocation(source: unknown): PlaceLocation {
  const out: PlaceLocation = {};
  if (!source || typeof source !== 'object') return out;
  for (const field of LOCATION_FIELDS) {
    const value = cleanLocationText((source as Record<string, unknown>)[field]);
    if (value) out[field] = value;
  }
  return out;
}

/** Maps a Nominatim jsonv2 reverse response to a PlaceLocation (null when it has nothing usable). */
export function locationFromNominatim(data: unknown): PlaceLocation | null {
  const address = (data as { address?: Record<string, unknown> } | null)?.address;
  if (!address || typeof address !== 'object') return null;
  const str = (k: string) => (typeof address[k] === 'string' ? (address[k] as string) : undefined);
  const cc = (str('country_code') ?? '').toUpperCase();

  const city = str('city') ?? str('town') ?? str('village') ?? str('municipality') ?? str('hamlet');
  let region = str('state') ?? str('province') ?? str('state_district') ?? str('region');
  const iso = str('ISO3166-2-lvl4');
  if (SHORT_REGION_COUNTRIES.has(cc) && iso?.startsWith(`${cc}-`)) region = iso.slice(cc.length + 1);
  const country = countryName(cc) ?? str('country');

  const loc = pickLocation({ city, region, country });
  return Object.keys(loc).length ? loc : null;
}

/**
 * Reverse geocoder for new map pins. `setting` is the REVERSE_GEOCODE_URL var:
 * unset uses public Nominatim, "off" disables lookups, anything else is a
 * Nominatim-compatible /reverse endpoint. Never throws: failures resolve null.
 */
export function makeReverseGeocoder(setting: string | undefined): Geocoder | undefined {
  const raw = (setting ?? '').trim();
  if (raw.toLowerCase() === 'off') return undefined;
  const base = raw || NOMINATIM_REVERSE_URL;
  return async (lat, lng) => {
    try {
      const url = new URL(base);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('lat', lat.toFixed(5));
      url.searchParams.set('lon', lng.toFixed(5));
      url.searchParams.set('zoom', '10');
      url.searchParams.set('addressdetails', '1');
      url.searchParams.set('accept-language', 'en');
      const res = await fetch(url.toString(), {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      return locationFromNominatim(await res.json());
    } catch {
      return null;
    }
  };
}
