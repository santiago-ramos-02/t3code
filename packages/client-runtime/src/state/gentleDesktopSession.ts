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
