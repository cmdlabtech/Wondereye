export interface LandmarkRequest {
  lat: number;
  lng: number;
  radius?: number;
}

export interface RawPOI {
  name: string;
  type: string;
  lat: number;
  lng: number;
  distance: number;
  wikipedia?: string;
  wikidata?: string;
  /** English Wikidata short description: a disambiguation hint for Grok only, never shown or copied. */
  hint?: string;
  description?: string;
  startDate?: string;
  architect?: string;
  city?: string;
}

export interface Landmark {
  name: string;
  type: string;
  distance: number;
  lat: number;
  lng: number;
  snippet: string;
  wikipedia?: string;
  wikidata?: string;
  description?: string;
  startDate?: string;
  architect?: string;
  city?: string;
}

export interface LandmarkDetailInput {
  name: string;
  type?: string;
  lat?: number;
  lng?: number;
  distance?: number;
  snippet?: string;
  wikipedia?: string;
  wikidata?: string;
  description?: string;
  startDate?: string;
  architect?: string;
  city?: string;
  units: 'imperial' | 'metric';
}

export interface LandmarkResponse {
  landmarks: Landmark[];
}

export type Bindings = {
  XAI_API_KEY: string;
  ALLOWED_ORIGIN?: string;
  LANDMARKS_CACHE: KVNamespace;
  DEV?: string;
  // Feedback (POST /api/feedback). Secrets: TURNSTILE_SECRET, GITHUB_FEEDBACK_TOKEN.
  // Vars: FEEDBACK_ENABLED ("true" to turn on), TURNSTILE_HOSTNAMES (comma list,
  // default "wondereye.app"), FEEDBACK_REPO (default "cmdlabtech/Wondereye"),
  // FEEDBACK_DRY_RUN ("true" = never call GitHub; local preview only).
  TURNSTILE_SECRET?: string;
  GITHUB_FEEDBACK_TOKEN?: string;
  FEEDBACK_ENABLED?: string;
  TURNSTILE_HOSTNAMES?: string;
  FEEDBACK_REPO?: string;
  FEEDBACK_DRY_RUN?: string;
  // Reverse geocoding for new map pins. Unset = public Nominatim; "off" = disabled;
  // otherwise a Nominatim-compatible /reverse URL (switchable without a code change).
  REVERSE_GEOCODE_URL?: string;
};
