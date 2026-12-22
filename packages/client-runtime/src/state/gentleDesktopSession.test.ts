import { describe, expect, it } from "vite-plus/test";

import { gentleDesignPageUrl } from "./gentleDesktopSession.ts";

describe("gentleDesignPageUrl", () => {
  it("swaps the design the canvas URL names for the requested one", () => {
    expect(gentleDesignPageUrl("http://127.0.0.1:4100/tok3n/d/login/", "pricing")).toBe(
      "http://127.0.0.1:4100/tok3n/d/pricing/",
    );
  });

  it("builds the page from the canvas root when no design is open", () => {
    expect(gentleDesignPageUrl("http://127.0.0.1:4100/tok3n/", "login")).toBe(
      "http://127.0.0.1:4100/tok3n/d/login/",
    );
  });

  it("encodes the slug", () => {
    expect(gentleDesignPageUrl("http://127.0.0.1:4100/tok3n/", "a b/c")).toBe(
      "http://127.0.0.1:4100/tok3n/d/a%20b%2Fc/",
    );
  });

  it("returns null for a URL that is not a canvas URL", () => {
    expect(gentleDesignPageUrl("not a url", "login")).toBeNull();
    expect(gentleDesignPageUrl("http://127.0.0.1:4100/", "login")).toBeNull();
  });
});
