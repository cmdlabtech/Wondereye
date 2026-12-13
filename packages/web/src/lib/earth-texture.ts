// Shared by the globe engine and vite.config.ts (keep this file free of asset imports).

/** Screens that may get the 8K earth: wide, with a fine pointer (desktop/laptop). */
export const EARTH_HD_MEDIA = "(min-width: 1024px) and (pointer: fine)";
/** Everything else preloads the 4K earth. */
export const EARTH_SD_MEDIA = `not all and ${EARTH_HD_MEDIA}`;
export const EARTH_HD_SIZE = 8192;
/** navigator.deviceMemory (GB) below this gets 4K: the 8K texture needs ~180 MB of GPU memory with mipmaps. */
export const EARTH_HD_MIN_MEMORY_GB = 4;

export type EarthTier = "8k" | "4k";

export function pickEarthTier(input: {
  hdMedia: boolean;
  maxTextureSize: number;
  deviceMemory?: number;
}): EarthTier {
  if (!input.hdMedia) return "4k";
  if (input.deviceMemory !== undefined && input.deviceMemory < EARTH_HD_MIN_MEMORY_GB) return "4k";
  return input.maxTextureSize >= EARTH_HD_SIZE ? "8k" : "4k";
}
