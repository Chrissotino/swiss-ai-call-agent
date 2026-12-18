/** Parse a configured public HTTPS origin without trusting any request headers. */
export function webhookOrigin(baseUrl?: string): string | undefined {
  if (!baseUrl) return;
  try {
    const url = new URL(baseUrl);
    if (url.protocol === "https:" && !url.username && !url.password &&
        url.pathname === "/" && !url.search && !url.hash) {
      return url.origin;
    }
  } catch {
    // Keep optional integrations disabled on invalid configuration.
  }
}

/** Only use the canonical URL after matching an exact configured origin. */
export function trustedUrl(input: string, baseUrl?: string): string {
  const origin = webhookOrigin(baseUrl);
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && url.origin === origin && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    // Invalid URL errors can include the input, including signed query strings.
  }
  throw new Error("Expected a URL on the configured HTTPS origin");
}
