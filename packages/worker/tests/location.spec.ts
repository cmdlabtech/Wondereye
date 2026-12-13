import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/index';
import { countryName, locationFromNominatim, makeReverseGeocoder, pickLocation } from '../src/location';
import { fitMapMetadata, MAP_METADATA_MAX_BYTES, metadataBytes, recordNewPlaces, type MapPlace } from '../src/map-place';

class FakeKV {
  store = new Map<string, string>();
  meta = new Map<string, unknown>();
  async get(k: string, type?: string) {
    const v = this.store.get(k);
    if (v == null) return null;
    return type === 'json' ? JSON.parse(v) : v;
  }
  async put(k: string, v: string, o?: { metadata?: unknown }) {
    if (o?.metadata !== undefined && metadataBytes(o.metadata) > 1024) throw new Error('metadata over 1024 bytes');
    this.store.set(k, v);
    if (o?.metadata !== undefined) this.meta.set(k, o.metadata);
  }
  async delete(k: string) { this.store.delete(k); }
  async list({ prefix }: { prefix: string }) {
    const keys = [...this.meta.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, metadata: this.meta.get(name) }));
    return { keys, list_complete: true };
  }
}

const ctx = (waits: Promise<unknown>[] = []) =>
  ({ waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} }) as unknown as ExecutionContext;

const CLOSTER = {
  address: { village: 'Closter', county: 'Bergen County', state: 'New Jersey', 'ISO3166-2-lvl4': 'US-NJ', country: 'United States', country_code: 'us' },
};
const PARIS = {
  address: { city: 'Paris', state: 'Ile-de-France', 'ISO3166-2-lvl4': 'FR-IDF', region: 'Metropolitan France', country: 'France', country_code: 'fr' },
};

describe('locationFromNominatim', () => {
  it('uses short state codes for the US, CA and AU', () => {
    expect(locationFromNominatim(CLOSTER)).toEqual({ city: 'Closter', region: 'NJ', country: 'United States' });
    expect(locationFromNominatim({ address: { city: 'Regina', state: 'Saskatchewan', 'ISO3166-2-lvl4': 'CA-SK', country_code: 'ca' } }))
      .toEqual({ city: 'Regina', region: 'SK', country: 'Canada' });
  });

  it('keeps full region names elsewhere and prefers state over region', () => {
    expect(locationFromNominatim(PARIS)).toEqual({ city: 'Paris', region: 'Ile-de-France', country: 'France' });
  });

  it('returns null without a usable address', () => {
    expect(locationFromNominatim(null)).toBeNull();
    expect(locationFromNominatim({ error: 'Unable to geocode' })).toBeNull();
    expect(locationFromNominatim({ address: { road: 'x' } })).toBeNull();
  });

  it('names countries in English from the ISO code', () => {
    expect(countryName('jp')).toBe('Japan');
    expect(countryName('zz1')).toBeUndefined();
  });

  it('pickLocation drops non-strings and caps length', () => {
    const loc = pickLocation({ city: 'A'.repeat(200), region: 7, country: '  "Peru"\n ' });
    expect(Array.from(loc.city!).length).toBe(64);
    expect(loc.region).toBeUndefined();
    expect(loc.country).toBe('Peru');
  });
});

describe('fitMapMetadata', () => {
  const huge = (): MapPlace => ({
    name: '寺'.repeat(150),
    type: 'temple',
    lat: 1,
    lng: 2,
    snippet: '😀'.repeat(400),
    by: 'Explorer #0001',
    at: '2026-12-13',
    city: '𝔸'.repeat(64),
    region: '𝔹'.repeat(64),
    country: '𝒞'.repeat(64),
  });

  it('never exceeds the byte cap, even with 4-byte characters everywhere', () => {
    const m = fitMapMetadata(huge());
    expect(metadataBytes(m)).toBeLessThanOrEqual(MAP_METADATA_MAX_BYTES);
  });

  it('trims the snippet before dropping location fields', () => {
    const m = fitMapMetadata({ ...huge(), name: 'Temple', city: 'Kyoto', region: 'Kyoto', country: 'Japan' });
    expect(metadataBytes(m)).toBeLessThanOrEqual(MAP_METADATA_MAX_BYTES);
    expect(m).toMatchObject({ city: 'Kyoto', region: 'Kyoto', country: 'Japan', by: 'Explorer #0001' });
    expect(m.snippet.length).toBeGreaterThan(0);
  });

  it('leaves small records untouched', () => {
    const rec: MapPlace = { name: 'X', type: 'museum', lat: 1, lng: 2, snippet: 'Short.', city: 'Oslo', country: 'Norway' };
    expect(fitMapMetadata(rec)).toEqual(rec);
  });
});

describe('GET /api/map location fields', () => {
  it('returns valid city/region/country and drops junk', async () => {
    const kv = new FakeKV();
    kv.meta.set('mapplace:a:1.000:2.000', { name: 'A', type: 'museum', lat: 1, lng: 2, snippet: '', city: 'Paris', region: 'Ile-de-France', country: 'France' });
    kv.meta.set('mapplace:b:3.000:4.000', { name: 'B', type: 'museum', lat: 3, lng: 4, snippet: '', city: { x: 1 }, region: '', country: 5 });
    const req = new Request('https://api.wondereye.app/api/map', { headers: { origin: 'https://wondereye.app' } });
    const res = await app.fetch(req, { ALLOWED_ORIGIN: 'https://wondereye.app', LANDMARKS_CACHE: kv, XAI_API_KEY: 'x' }, ctx());
    const data = (await res.json()) as { landmarks: any[] };
    const byName = Object.fromEntries(data.landmarks.map((l) => [l.name, l]));
    expect(byName.A).toMatchObject({ city: 'Paris', region: 'Ile-de-France', country: 'France' });
    expect(Object.keys(byName.B).sort()).toEqual(['lat', 'lng', 'name', 'snippet', 'type']);
  });

  it('caches the aggregate under map-cache:v3', async () => {
    const kv = new FakeKV();
    kv.meta.set('mapplace:a:1.000:2.000', { name: 'A', type: 'museum', lat: 1, lng: 2, snippet: '', city: 'Oslo' });
    const waits: Promise<unknown>[] = [];
    const req = new Request('https://api.wondereye.app/api/map', { headers: { origin: 'https://wondereye.app' } });
    await app.fetch(req, { ALLOWED_ORIGIN: 'https://wondereye.app', LANDMARKS_CACHE: kv, XAI_API_KEY: 'x' }, ctx(waits));
    await Promise.all(waits);
    expect(JSON.parse(kv.store.get('map-cache:v3')!).landmarks[0].city).toBe('Oslo');
  });
});

describe('POST /api/landmarks reverse geocoding', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  async function post(kv: FakeKV, landmarks: unknown[], env: Record<string, unknown> = {}) {
    const realGet = kv.get.bind(kv);
    (kv as any).get = async (k: string, t?: string) => (k.startsWith('mapplace:') ? realGet(k, t) : t === 'json' ? { landmarks } : null);
    const waits: Promise<unknown>[] = [];
    const req = new Request('https://api.wondereye.app/api/landmarks', {
      method: 'POST',
      headers: { origin: 'https://wondereye.app', 'content-type': 'application/json', 'cf-connecting-ip': `10.1.0.${Math.floor(Math.random() * 250)}` },
      body: JSON.stringify({ lat: 10, lng: 20, radius: 500, lang: 'en' }),
    });
    const res = await app.fetch(req, { ALLOWED_ORIGIN: 'https://wondereye.app', LANDMARKS_CACHE: kv, XAI_API_KEY: 'x', ...env }, ctx(waits));
    await Promise.all(waits);
    return res;
  }

  it('stores the location on a new pin and returns it from /api/map within the byte cap', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(CLOSTER), { status: 200 }));
    const kv = new FakeKV();
    const res = await post(kv, [{ name: 'Abram Demaree House', type: 'house', lat: 10, lng: 20, snippet: 'A house.', distance: 0 }]);
    expect(res.status).toBe(200);
    const key = 'mapplace:abram-demaree-house:10.000:20.000';
    expect(JSON.parse(kv.store.get(key)!)).toMatchObject({ city: 'Closter', region: 'NJ', country: 'United States' });
    expect(metadataBytes(kv.meta.get(key))).toBeLessThanOrEqual(MAP_METADATA_MAX_BYTES);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('nominatim.openstreetmap.org/reverse');
    expect((init as RequestInit).headers).toMatchObject({ 'User-Agent': expect.stringContaining('Wondereye') });
  });

  it('keeps the pin (with the OSM city hint) when the lookup throws', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const kv = new FakeKV();
    const res = await post(kv, [{ name: 'Fresh', type: 'museum', lat: 10, lng: 20, snippet: 'f', distance: 0, city: 'Hint City' }]);
    expect(res.status).toBe(200);
    const rec = JSON.parse(kv.store.get('mapplace:fresh:10.000:20.000')!);
    expect(rec).toMatchObject({ name: 'Fresh', city: 'Hint City' });
    expect(rec.country).toBeUndefined();
  });

  it('keeps the pin when the lookup hangs past the timeout', async () => {
    fetchMock.mockImplementation((_u: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))));
    const kv = new FakeKV();
    const res = await post(kv, [{ name: 'Slow', type: 'museum', lat: 10, lng: 20, snippet: 's', distance: 0 }]);
    expect(res.status).toBe(200);
    expect(JSON.parse(kv.store.get('mapplace:slow:10.000:20.000')!).name).toBe('Slow');
  }, 10_000);

  it('keeps the pin on a non-OK response', async () => {
    fetchMock.mockResolvedValue(new Response('busy', { status: 429 }));
    const kv = new FakeKV();
    await post(kv, [{ name: 'Busy', type: 'museum', lat: 10, lng: 20, snippet: 'b', distance: 0 }]);
    expect(JSON.parse(kv.store.get('mapplace:busy:10.000:20.000')!).city).toBeUndefined();
  });

  it('makes no lookup when REVERSE_GEOCODE_URL is off', async () => {
    const kv = new FakeKV();
    await post(kv, [{ name: 'Quiet', type: 'museum', lat: 10, lng: 20, snippet: 'q', distance: 0 }], { REVERSE_GEOCODE_URL: 'off' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(kv.store.has('mapplace:quiet:10.000:20.000')).toBe(true);
  });
});

describe('recordNewPlaces', () => {
  it('spaces lookups and skips existing records', async () => {
    const kv = new FakeKV();
    kv.store.set('mapplace:old:1.000:1.000', '{}');
    const calls: number[] = [];
    const geocode = async () => { calls.push(Date.now()); return { country: 'Japan' }; };
    const places = [
      { name: 'Old', type: 't', lat: 1, lng: 1, snippet: '' },
      { name: 'A', type: 't', lat: 2, lng: 2, snippet: '' },
      { name: 'B', type: 't', lat: 3, lng: 3, snippet: '' },
    ];
    await recordNewPlaces(kv as unknown as KVNamespace, places, undefined, geocode, 200);
    expect(calls).toHaveLength(2);
    expect(calls[1] - calls[0]).toBeGreaterThanOrEqual(195);
    expect(JSON.parse(kv.store.get('mapplace:b:3.000:3.000')!).country).toBe('Japan');
  });

  it('a custom endpoint replaces Nominatim', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify(PARIS)));
    vi.stubGlobal('fetch', f);
    const loc = await makeReverseGeocoder('https://geo.example.test/reverse')!(48.85, 2.29);
    vi.unstubAllGlobals();
    expect(String(f.mock.calls[0][0])).toMatch(/^https:\/\/geo\.example\.test\/reverse\?/);
    expect(loc).toEqual({ city: 'Paris', region: 'Ile-de-France', country: 'France' });
  });
});
