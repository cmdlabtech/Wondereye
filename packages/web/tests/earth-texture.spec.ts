import { describe, expect, it } from "vitest";
import { EARTH_HD_MEDIA, EARTH_SD_MEDIA, pickEarthTier } from "../src/lib/earth-texture";

describe("pickEarthTier", () => {
  it("gives 8K only to HD screens whose GPU takes 8192px textures", () => {
    expect(pickEarthTier({ hdMedia: true, maxTextureSize: 16384 })).toBe("8k");
    expect(pickEarthTier({ hdMedia: true, maxTextureSize: 8192, deviceMemory: 8 })).toBe("8k");
  });

  it("falls back to 4K on small GPUs, low memory, phones, or a failed probe", () => {
    expect(pickEarthTier({ hdMedia: true, maxTextureSize: 4096 })).toBe("4k");
    expect(pickEarthTier({ hdMedia: true, maxTextureSize: 16384, deviceMemory: 2 })).toBe("4k");
    expect(pickEarthTier({ hdMedia: false, maxTextureSize: 16384 })).toBe("4k");
    expect(pickEarthTier({ hdMedia: true, maxTextureSize: 0 })).toBe("4k");
  });

  it("preload media queries are complements", () => {
    expect(EARTH_SD_MEDIA).toBe(`not all and ${EARTH_HD_MEDIA}`);
  });
});
