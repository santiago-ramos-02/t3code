import { describe, expect, it } from "vite-plus/test";

import {
  gentleCredentialDetail,
  gentleCredentialGroups,
  gentleCredentialsReloadHeadline,
  gentleDesignPageUrl,
} from "./gentleDesktopSession.ts";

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

describe("gentleCredentialDetail", () => {
  it("says where a configured credential comes from", () => {
    expect(gentleCredentialDetail({ configured: true, type: "oauth", source: "stored" })).toBe(
      "OAuth · Pi credential store",
    );
  });

  it("names what it knows when only the type or the source is known", () => {
    expect(gentleCredentialDetail({ configured: true, type: "api_key", source: null })).toBe(
      "API key",
    );
    expect(gentleCredentialDetail({ configured: true, type: null, source: "environment" })).toBe(
      "Environment",
    );
    expect(gentleCredentialDetail({ configured: true, type: null, source: null })).toBe(
      "Configured",
    );
  });

  it("says a provider without a credential is not configured", () => {
    expect(gentleCredentialDetail({ configured: false, type: null, source: null })).toBe(
      "Not configured",
    );
  });
});

describe("gentleCredentialGroups", () => {
  it("lists configured providers first and names the rest in one line", () => {
    expect(
      gentleCredentialGroups([
        {
          provider: "bedrock",
          displayName: "Amazon Bedrock",
          configured: false,
          type: null,
          source: null,
        },
        {
          provider: "openai",
          displayName: "OpenAI",
          configured: true,
          type: "oauth",
          source: "stored",
        },
        { provider: "groq", configured: false, type: null, source: null },
        {
          provider: "google",
          displayName: "Google",
          configured: true,
          type: "api_key",
          source: "environment",
        },
      ]),
    ).toEqual({
      configured: [
        { provider: "openai", name: "OpenAI", detail: "OAuth · Pi credential store" },
        { provider: "google", name: "Google", detail: "API key · Environment" },
      ],
      notConfigured: { label: "Not configured", names: "Amazon Bedrock, groq" },
    });
  });

  it("has no not-configured line when every provider is configured", () => {
    expect(
      gentleCredentialGroups([{ provider: "openai", configured: true, type: null, source: null }])
        .notConfigured,
    ).toBeNull();
  });
});

describe("gentleCredentialsReloadHeadline", () => {
  it("reports an interrupted reload first", () => {
    expect(gentleCredentialsReloadHeadline({ aborted: true, failedProviders: ["a"] })).toBe(
      "The reload was interrupted. Try again.",
    );
  });

  it("lists the providers that could not refresh", () => {
    expect(gentleCredentialsReloadHeadline({ aborted: false, failedProviders: ["a", "b"] })).toBe(
      "Reloaded, but could not refresh a, b.",
    );
  });

  it("confirms a clean reload", () => {
    expect(gentleCredentialsReloadHeadline({ aborted: false, failedProviders: [] })).toBe(
      "Credentials reloaded.",
    );
  });
});
