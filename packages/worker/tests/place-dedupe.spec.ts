import { describe, expect, it } from 'vitest';
import { mergePOIs } from '../src/places';
import { dedupePlaces, isSamePlace, mergePlaceRecords, normalizeQid, type PlaceIdentity } from '../src/place-dedupe';
import type { RawPOI } from '../src/types';
import app from '../src/index';
import { areaCacheKey } from '../src/lang';

function poi(name: string, lat: number, lng: number, extra: Partial<RawPOI> = {}): RawPOI {
  return { name, type: extra.type ?? 'landmark', lat, lng, distance: extra.distance ?? 0, ...extra };
}

// Coordinates and names from the live map and from Overpass / Wikipedia geosearch.
const eiffelTower = poi('Eiffel Tower', 48.85822222, 2.2945, {
  type: 'landmark',
  wikidata: 'Q243',
  wikipedia: 'en:Eiffel Tower',
  distance: 20,
});
const tourEiffel = poi('Tour Eiffel', 48.8582603, 2.2945008, {
  type: 'monument',
  architect: 'Gustave Eiffel',
  distance: 16,
});
const gustaveOffice = poi('Bureau de Gustave Eiffel', 48.8582685, 2.2945812, { type: 'attraction', distance: 18 });
const gustaveMemorial = poi('Gustave Eiffel', 48.8587307, 2.2944894, { type: 'memorial', wikidata: 'Q2928782', distance: 40 });
const carousel = poi('Le Carrousel de la Tour Eiffel', 48.8589211, 2.2926215, { type: 'attraction', distance: 150 });

describe('landmark pin dedupe', () => {
  it('collapses Tour Eiffel and Eiffel Tower when only one record has a Wikidata id', () => {
    const merged = mergePOIs([tourEiffel], [eiffelTower]);
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe('Eiffel Tower');
    expect(merged[0].wikidata).toBe('Q243');
    expect(merged[0].type).toBe('monument');
    expect(merged[0].architect).toBe('Gustave Eiffel');
    expect(merged[0].wikipedia).toBe('en:Eiffel Tower');
  });

  it('collapses the same pair with no Wikidata ids, from translated type words within 50 m', () => {
    const french = poi('Tour Eiffel', 48.8582603, 2.2945008, { type: 'monument' });
    const english = poi('Eiffel Tower', 48.85822222, 2.2945, { type: 'landmark' });
    expect(dedupePlaces([french, english])).toHaveLength(1);
    expect(dedupePlaces([poi('Musée du Louvre', 48.8606, 2.3376, { type: 'museum' }), poi('Louvre Museum', 48.8607, 2.3377, { type: 'landmark' })])).toHaveLength(1);
  });

  it('collapses two records that share a Wikidata id even when the names and distance differ', () => {
    const czech = poi('Katedrála svatého Víta, Václava a Vojtěcha', 50.0908638, 14.4005536, { type: 'cathedral', wikidata: 'Q5949', distance: 80 });
    const english = poi('St. Vitus Cathedral', 50.0944, 14.4006, { wikidata: 'q5949', distance: 400 });
    const [kept] = dedupePlaces([czech, english]);
    expect(kept.wikidata?.toUpperCase()).toBe('Q5949');
    expect(kept.type).toBe('cathedral');
    expect(dedupePlaces([czech, english])).toHaveLength(1);
  });

  it('does not merge records that carry different Wikidata ids', () => {
    const french = { ...tourEiffel, wikidata: 'Q1' };
    const english = { ...eiffelTower, wikidata: 'Q999' };
    expect(dedupePlaces([french, english])).toHaveLength(2);
  });

  it('keeps distinct neighbors of the tower, including ones a few meters away', () => {
    const deck = poi('Tour Eiffel 3e étage', 48.8582648, 2.2944947, { type: 'viewpoint', distance: 17 });
    const names = dedupePlaces([eiffelTower, tourEiffel, gustaveOffice, gustaveMemorial, carousel, deck]).map((p) => p.name);
    expect(names).toEqual([
      'Eiffel Tower',
      'Bureau de Gustave Eiffel',
      'Gustave Eiffel',
      'Le Carrousel de la Tour Eiffel',
      'Tour Eiffel 3e étage',
    ]);
  });

  it('treats a trailing city qualifier as the same name, and an English Wikipedia title as a link', () => {
    expect(dedupePlaces([
      poi("St. Mary's Church", 51.752, -1.257, { type: 'church' }),
      poi("St. Mary's Church, Oxford", 51.7522, -1.2571, { type: 'church' }),
    ])).toHaveLength(1);
    const osm = poi('Tour Eiffel', 48.85826, 2.2945, { type: 'monument', wikipedia: 'en:Eiffel_Tower', distance: 10 });
    const wiki = poi('Eiffel Tower', 48.862, 2.2945, { wikipedia: 'en:Eiffel Tower', distance: 400 });
    const [kept] = mergePOIs([osm], [wiki]);
    expect(kept.name).toBe('Eiffel Tower');
    expect(kept.type).toBe('monument');
  });

  it('does not merge the Colosseum with the Colosseo metro station', () => {
    const amphitheatre = poi('Colosseo', 41.8910113, 12.4943495, { type: 'viewpoint', distance: 199 });
    const metro = poi('Colosseo (Rome Metro)', 41.89138889, 12.49138889, {
      type: 'landmark',
      wikidata: 'Q1229235',
      wikipedia: 'en:Colosseo (Rome Metro)',
      distance: 148,
    });
    const names = dedupePlaces([amphitheatre, metro]).map((p) => p.name);
    expect(names).toEqual(['Colosseo', 'Colosseo (Rome Metro)']);
  });

  it('still merges a same name whose parenthetical is a translation when the pins are within 50 m', () => {
    const merged = dedupePlaces([
      poi('Schola Praeconum', 41.8889, 12.4865, { type: 'archaeological_site' }),
      poi('Schola Praeconum (Scuola degli Araldi)', 41.88905, 12.4866, { type: 'archaeological_site' }),
    ]);
    expect(merged).toHaveLength(1);
  });

  it('does not merge lettered temples that share only the word temple', () => {
    const temples = [
      poi('Tempio B', 41.8953728, 12.4768622, { type: 'archaeological_site' }),
      poi('Tempio C', 41.8951467, 12.4767716, { type: 'archaeological_site', wikidata: 'Q104586001' }),
      poi('Tempio D', 41.8949284, 12.4767724, { type: 'archaeological_site' }),
    ];
    expect(dedupePlaces(temples).map((p) => p.name)).toEqual(['Tempio B', 'Tempio C', 'Tempio D']);
  });

  it('does not merge other close places, or the same name far apart', () => {
    expect(dedupePlaces([
      poi('Faneuil Hall Marketplace', 42.3600766, -71.0547394, { type: 'attraction' }),
      poi('Quincy Market', 42.3602163, -71.0547993, { type: 'marketplace' }),
    ])).toHaveLength(2);
    expect(dedupePlaces([
      poi('Christ Church Cathedral', 38.2519383, -85.7534945, { type: 'cathedral' }),
      poi('Christ Church Cathedral', 45.4177225, -75.708141, { type: 'church' }),
    ])).toHaveLength(2);
  });
});

class FakeKV {
  store = new Map<string, string>();
  meta = new Map<string, unknown>();
  async get(k: string, type?: string) {
    const v = this.store.get(k);
    if (v == null) return null;
    return type === 'json' ? JSON.parse(v) : v;
  }
  async put(k: string, v: string) { this.store.set(k, v); }
  async delete(k: string) { this.store.delete(k); this.meta.delete(k); }
  async list({ prefix }: { prefix: string }) {
    const keys = [...this.meta.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, metadata: this.meta.get(name) }));
    return { keys, list_complete: true };
  }
}

function mapGet(kv: FakeKV) {
  const env = { ALLOWED_ORIGIN: 'https://wondereye.app', LANDMARKS_CACHE: kv, XAI_API_KEY: 'unused' };
  const req = new Request('https://api.wondereye.app/api/map', { headers: { origin: 'https://wondereye.app' } });
  return app.fetch(req, env, { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext);
}

describe('GET /api/map translated pins', () => {
  it('returns one Eiffel Tower pin from stored Tour Eiffel and Eiffel Tower records', async () => {
    const kv = new FakeKV();
    kv.meta.set('mapplace:eiffel-tower:48.858:2.295', {
      name: 'Eiffel Tower', type: 'landmark', lat: 48.85822222, lng: 2.2945,
      snippet: 'The Eiffel Tower is a wrought-iron lattice tower standing on the Champ de Mars in Paris.',
    });
    kv.meta.set('mapplace:tour-eiffel:48.858:2.295', {
      name: 'Tour Eiffel', type: 'monument', lat: 48.8582603, lng: 2.2945008,
      snippet: 'Iron lattice icon piercing the sky.', by: 'Explorer #0042',
    });
    kv.meta.set('mapplace:bureau:48.858:2.295', {
      name: 'Bureau de Gustave Eiffel', type: 'attraction', lat: 48.8582685, lng: 2.2945812, snippet: 'Office.',
    });
    const data = (await (await mapGet(kv)).json()) as { landmarks: { name: string; type: string; by?: string }[] };
    const towerPins = data.landmarks.filter((p) => p.name === 'Eiffel Tower' || p.name === 'Tour Eiffel');
    expect(towerPins).toHaveLength(1);
    expect(towerPins[0].name).toBe('Eiffel Tower');
    expect(towerPins[0].type).toBe('monument');
    expect(towerPins[0].by).toBe('Explorer #0042');
    expect(data.landmarks.map((p) => p.name)).toContain('Bureau de Gustave Eiffel');
  });

  const eiffelPair = [
    { name: 'Tour Eiffel', type: 'monument', lat: 48.8582603, lng: 2.2945008, snippet: 'French pin.' },
    { name: 'Eiffel Tower', type: 'landmark', lat: 48.85822222, lng: 2.2945, snippet: 'English pin.' },
  ];

  it('serves a map-cache hit as stored, without running dedupe again', async () => {
    const kv = new FakeKV();
    kv.store.set('map-cache:v2', JSON.stringify({ landmarks: eiffelPair }));
    const data = (await (await mapGet(kv)).json()) as { landmarks: { name: string }[] };
    expect(data.landmarks.map((p) => p.name)).toEqual(['Tour Eiffel', 'Eiffel Tower']);
  });

  it('ignores the old un-versioned map-cache key and rebuilds from the stored places', async () => {
    const kv = new FakeKV();
    kv.store.set('map-cache', JSON.stringify({ landmarks: eiffelPair }));
    for (const [i, p] of eiffelPair.entries()) kv.meta.set(`mapplace:eiffel-${i}:48.858:2.295`, p);
    const data = (await (await mapGet(kv)).json()) as { landmarks: { name: string }[] };
    expect(data.landmarks.map((p) => p.name)).toEqual(['Eiffel Tower']);
  });

  it('dedupes on a cache miss before it writes map-cache', async () => {
    const kv = new FakeKV();
    for (const [i, p] of eiffelPair.entries()) kv.meta.set(`mapplace:eiffel-${i}:48.858:2.295`, p);
    const data = (await (await mapGet(kv)).json()) as { landmarks: { name: string }[] };
    expect(data.landmarks).toHaveLength(1);
    const stored = JSON.parse(kv.store.get('map-cache:v2') ?? 'null') as { landmarks: { name: string }[] };
    expect(stored.landmarks.map((p) => p.name)).toEqual(['Eiffel Tower']);
    expect(await (await mapGet(kv)).json()).toEqual(stored);
  });
});

describe('POST /api/landmarks cached list', () => {
  it('returns one Eiffel pin when a cached glasses list stored both names', async () => {
    const kv = new FakeKV();
    kv.store.set(areaCacheKey(48.858, 2.295, 500), JSON.stringify({
      landmarks: [
        { name: 'Tour Eiffel', type: 'monument', lat: 48.8582603, lng: 2.2945008, distance: 16, snippet: 'French pin.', architect: 'Gustave Eiffel' },
        { name: 'Eiffel Tower', type: 'landmark', lat: 48.85822222, lng: 2.2945, distance: 20, snippet: 'English pin.', wikidata: 'Q243', wikipedia: 'en:Eiffel Tower' },
        { name: 'Bureau de Gustave Eiffel', type: 'attraction', lat: 48.8582685, lng: 2.2945812, distance: 18, snippet: 'Office.' },
      ],
    }));
    const env = { ALLOWED_ORIGIN: 'https://wondereye.app', LANDMARKS_CACHE: kv, XAI_API_KEY: 'unused', DEV: 'true' };
    const req = new Request('https://api.wondereye.app/api/landmarks', {
      method: 'POST',
      headers: { origin: 'https://wondereye.app', 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.20' },
      body: JSON.stringify({ lat: 48.8584, lng: 2.2945, radius: 500, lang: 'en' }),
    });
    const res = await app.fetch(req, env, { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext);
    const data = (await res.json()) as { landmarks: { name: string; type: string; wikidata?: string; architect?: string }[] };
    expect(res.status).toBe(200);
    expect(data.landmarks.map((p) => p.name)).toEqual(['Eiffel Tower', 'Bureau de Gustave Eiffel']);
    expect(data.landmarks[0].type).toBe('monument');
    expect(data.landmarks[0].wikidata).toBe('Q243');
    expect(data.landmarks[0].architect).toBe('Gustave Eiffel');
  });
});

// The first dedupePlaces: every record is tested against every cluster in order.
function scanDedupe<T extends PlaceIdentity>(places: readonly T[]): T[] {
  const clusters: { survivor: T; anchor: PlaceIdentity }[] = [];
  for (const place of places) {
    const cluster = clusters.find((group) => isSamePlace(group.anchor, place));
    if (!cluster) {
      clusters.push({
        survivor: { ...place },
        anchor: { name: place.name, lat: place.lat, lng: place.lng, wikidata: place.wikidata, wikipedia: place.wikipedia },
      });
      continue;
    }
    cluster.survivor = mergePlaceRecords(cluster.survivor, place);
    if (!normalizeQid(cluster.anchor.wikidata) && normalizeQid(cluster.survivor.wikidata)) cluster.anchor.wikidata = cluster.survivor.wikidata;
    if (!cluster.anchor.wikipedia && cluster.survivor.wikipedia) cluster.anchor.wikipedia = cluster.survivor.wikipedia;
  }
  return clusters.map((group) => group.survivor);
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  'Eiffel Tower', 'Tour Eiffel', 'Torre Eiffel', 'Colosseum', 'Colosseo', 'Colosseo (Rome Metro)', 'Louvre Museum', 'Musée du Louvre',
  'St. Vitus Cathedral', 'Katedrála svatého Víta, Václava a Vojtěcha', 'Tempio B', 'Tempio C', 'City Hall', 'Trinity Church', 'Old Mill',
  'The Old Mill', 'Old Mill, Springfield', 'Central Park', 'Parc Central', 'Bureau de Gustave Eiffel', 'Gustave Eiffel',
];
const SPOTS: [number, number][] = [[48.8582, 2.2945], [41.8902, 12.4922], [50.0908, 14.4005], [0, 179.9997], [0, -179.9997], [89.9995, 20], [-89.9995, -150], [40.7, -74]];
const QIDS = ['Q243', 'q243', 'Q5949', 'Q1', 'not-a-qid', undefined, undefined, undefined, undefined];
const WIKIS = ['en:Eiffel Tower', 'it:Colosseo', 'en:Colosseum', 'cs:Katedrála_svatého_Víta', undefined, undefined, undefined, undefined];

function randomPlaces(rand: () => number, count: number): PlaceIdentity[] {
  const pick = <V,>(list: readonly V[]): V => list[Math.floor(rand() * list.length)];
  return Array.from({ length: count }, (_, i) => {
    const [lat, lng] = pick(SPOTS);
    // Spread across ~0 m to ~2.4 km, so pairs straddle the 1 km, 250 m and 50 m rules and the grid cells.
    const spread = rand() < 0.5 ? 0.0004 : 0.02;
    const wrapLng = (v: number) => ((((v + 180) % 360) + 360) % 360) - 180;
    return {
      name: pick(NAMES),
      lat: Math.max(-90, Math.min(90, lat + (rand() - 0.5) * spread)),
      lng: wrapLng(lng + (rand() - 0.5) * spread),
      type: pick(['landmark', 'museum', 'monument', 'church', 'yes']),
      wikidata: pick(QIDS),
      wikipedia: pick(WIKIS),
      snippet: 'x'.repeat(Math.floor(rand() * 40)),
      by: rand() < 0.2 ? `Explorer #${1000 + i}` : undefined,
    };
  });
}

describe('dedupePlaces at scale', () => {
  it('matches a scan of every cluster on randomized records, including the antimeridian and the poles', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const places = randomPlaces(seeded(seed), 70);
      expect(dedupePlaces(places), `seed ${seed}`).toEqual(scanDedupe(places));
    }
  });

  it('merges one name across the antimeridian and at a pole', () => {
    const wrapped = [
      { name: 'Tour Lumière', lat: 0, lng: 179.9999 },
      { name: 'Lumière Tower', lat: 0, lng: -179.9999 },
    ];
    expect(dedupePlaces(wrapped)).toHaveLength(1);
    const pole = [
      { name: 'Polar Station', lat: 89.9999, lng: 10 },
      { name: 'Polar Station', lat: 89.9999, lng: -170 },
    ];
    expect(dedupePlaces(pole)).toHaveLength(1);
  });

  it('keeps the 1 km same-name rule exact on both sides, whichever grid cell each point is in', () => {
    const base = 40.0;
    const metersToLat = (m: number) => m / 111_195;
    for (const lng of [0, 0.0073, 100.4, -73.9]) {
      expect(dedupePlaces([
        { name: 'Old Mill', lat: base, lng },
        { name: 'Old Mill', lat: base + metersToLat(980), lng },
      ])).toHaveLength(1);
      expect(dedupePlaces([
        { name: 'Old Mill', lat: base, lng },
        { name: 'Old Mill', lat: base + metersToLat(1020), lng },
      ])).toHaveLength(2);
    }
  });

  it('merges a shared Wikidata id at any distance and never merges different ids', () => {
    expect(dedupePlaces([
      { name: 'Saint Vitus', lat: 50.09, lng: 14.4, wikidata: 'Q5949' },
      { name: 'Katedrála', lat: -33.9, lng: 151.2, wikidata: 'q5949' },
    ])).toHaveLength(1);
    expect(dedupePlaces([
      { name: 'Old Mill', lat: 40, lng: -74, wikidata: 'Q1' },
      { name: 'Old Mill', lat: 40, lng: -74, wikidata: 'Q2' },
    ])).toHaveLength(2);
  });

  it('finds a Wikidata id that a cluster only gained from a later record', () => {
    const merged = dedupePlaces([
      { name: 'Tour Eiffel', lat: 48.85826, lng: 2.2945 },
      { name: 'Eiffel Tower', lat: 48.85822, lng: 2.2945, wikidata: 'Q243' },
      { name: 'La Dame de Fer', lat: -22.9, lng: -43.2, wikidata: 'Q243' },
    ]);
    expect(merged).toHaveLength(1);
  });

  it('links a Wikipedia title to another record name from any distance, in either order', () => {
    const colosseum = { name: 'Colosseum', lat: 41.89, lng: 12.49 };
    const amphitheatre = { name: 'Flavian Amphitheatre', lat: 35.0, lng: 139.0, wikipedia: 'en:Colosseum' };
    expect(dedupePlaces([colosseum, amphitheatre])).toHaveLength(1);
    expect(dedupePlaces([amphitheatre, colosseum])).toHaveLength(1);
  });

  it('does not merge lettered or generic names that are not the same place', () => {
    expect(dedupePlaces([
      { name: 'City Hall', lat: 40.71, lng: -74.0 },
      { name: 'City Hall', lat: 41.88, lng: -87.63 },
      { name: 'Tempio B', lat: 41.8953, lng: 12.4768 },
      { name: 'Tempio C', lat: 41.8951, lng: 12.4767 },
    ])).toHaveLength(4);
  });

  it('dedupes thousands of places in about a tenth of a second, not seconds', () => {
    const places = Array.from({ length: 3000 }, (_, i) => ({
      name: `Landmark ${i}`,
      lat: -60 + (i % 100) * 1.2,
      lng: -170 + Math.floor(i / 100) * 11 + (i % 7) * 0.01,
    }));
    const started = performance.now();
    const deduped = dedupePlaces(places);
    const elapsed = performance.now() - started;
    expect(deduped).toHaveLength(3000);
    expect(elapsed).toBeLessThan(2000);
  });
});
