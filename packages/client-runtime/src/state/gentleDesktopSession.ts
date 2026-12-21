import type { GentleDesktopAuthProvider, GentleDesktopCredentialsReload } from "@t3tools/contracts";
import { mSource, msg, type M } from "gt-i18n";

/**
 * The page of design `slug` on the canvas server `canvasUrl` names. The canvas URL is
 * `<origin>/<token>/` or `<origin>/<token>/d/<current slug>/`, so the token is its first path
 * segment; null when the URL is not one.
 */
export function gentleDesignPageUrl(canvasUrl: string, slug: string): string | null {
  try {
    const url = new URL(canvasUrl);
    const token = url.pathname.split("/").find((segment) => segment.length > 0);
    if (token === undefined) return null;
    return new URL(`/${token}/d/${encodeURIComponent(slug)}/`, url).href;
  } catch {
    return null;
  }
}

const CREDENTIAL_TYPE = {
  oauth: msg("OAuth"),
  api_key: msg("API key"),
};

const CREDENTIAL_SOURCE = {
  stored: msg("Pi credential store"),
  runtime: msg("Runtime"),
  environment: msg("Environment"),
  models_json: msg("models.json"),
  extension: msg("Provider extension"),
};

/** One provider's credential in words: its type and where Pi found it, never a value. */
export function gentleCredentialDetail(
  provider: Pick<GentleDesktopAuthProvider, "configured" | "type" | "source">,
  resolve: M = mSource,
): string {
  if (!provider.configured) return resolve(msg("Not configured"));
  const type = provider.type === null ? null : resolve(CREDENTIAL_TYPE[provider.type]);
  const source = provider.source === null ? null : resolve(CREDENTIAL_SOURCE[provider.source]);
  if (type !== null && source !== null) return resolve(msg`${{ type }} · ${{ source }}`);
  return type ?? source ?? resolve(msg("Configured"));
}

/**
 * A session's credentials as a reader scans them: each configured provider with its detail, then
 * every other provider's name in one line, since Pi lists dozens it has no credential for.
 */
export function gentleCredentialGroups(
  providers: ReadonlyArray<GentleDesktopAuthProvider>,
  resolve: M = mSource,
) {
  const unconfigured = providers.filter((provider) => !provider.configured);
  return {
    configured: providers
      .filter((provider) => provider.configured)
      .map((provider) => ({
        provider: provider.provider,
        name: provider.displayName ?? provider.provider,
        detail: gentleCredentialDetail(provider, resolve),
      })),
    notConfigured:
      unconfigured.length === 0
        ? null
        : {
            label: resolve(msg("Not configured")),
            names: unconfigured
              .map((provider) => provider.displayName ?? provider.provider)
              .join(", "),
          },
  };
}

/** What a credentials reload did, in one sentence. */
export function gentleCredentialsReloadHeadline(
  outcome: Pick<GentleDesktopCredentialsReload, "aborted" | "failedProviders">,
  resolve: M = mSource,
): string {
  if (outcome.aborted) return resolve(msg("The reload was interrupted. Try again."));
  if (outcome.failedProviders.length > 0) {
    const providers = outcome.failedProviders.join(", ");
    return resolve(msg`Reloaded, but could not refresh ${{ providers }}.`);
  }
  return resolve(msg("Credentials reloaded."));
}
