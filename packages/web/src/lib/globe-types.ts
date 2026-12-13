import type { Landmark } from "./landmarks";

export type MarkerKind = "pin" | "geocode";

export type MarkerPick = {
  kind: MarkerKind;
  lat: number;
  lng: number;
  landmark?: Landmark;
  label?: string;
};

export const FLY_LANDMARK_DIST = 1.42;
export const FLY_PLACE_DIST = 1.32;
// Hashed by Vite (served from /assets/ with an immutable cache). index.html
// preloads each file with crossorigin="anonymous" (matching the TextureLoader's
// default CORS mode) behind a media query, so a phone never downloads the 8K
// file. Source: NASA Earth Observatory, Blue Marble Next Generation with
// topography and bathymetry, December 2004 (world.topo.bathy.200412, 21600x10800).
export { default as EARTH_URL_8K } from "../assets/earth-blue-marble-8k.webp";
export { default as EARTH_URL_4K } from "../assets/earth-blue-marble-4k.webp";
