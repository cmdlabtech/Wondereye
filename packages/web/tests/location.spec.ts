import { describe, expect, it } from "vitest";
import { formatLocation } from "../src/lib/landmarks";

describe("formatLocation", () => {
  it("joins the parts that exist, in order", () => {
    expect(formatLocation({ city: "Kyoto", region: "Kyoto Prefecture", country: "Japan" })).toBe("Kyoto, Kyoto Prefecture, Japan");
    expect(formatLocation({ city: "Lisbon", country: "Portugal" })).toBe("Lisbon, Portugal");
    expect(formatLocation({ region: "NV", country: "United States" })).toBe("NV, United States");
    expect(formatLocation({ country: "Japan" })).toBe("Japan");
    expect(formatLocation({ city: "Lisbon" })).toBe("Lisbon");
  });

  it("treats blank, whitespace and non-string values as missing", () => {
    expect(formatLocation({ city: "  ", region: "", country: undefined })).toBe("");
    expect(formatLocation({ city: " Oslo ", country: null as unknown as string })).toBe("Oslo");
    expect(formatLocation(undefined)).toBe("");
  });

  it("drops repeats regardless of case", () => {
    expect(formatLocation({ city: "Singapore", region: "singapore", country: "Singapore" })).toBe("Singapore");
    expect(formatLocation({ city: "Paris", region: "Ile-de-France", country: "France" })).toBe("Paris, Ile-de-France, France");
  });
});
