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
