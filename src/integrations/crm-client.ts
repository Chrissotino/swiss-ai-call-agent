import "dotenv/config";
import axios, { type AxiosInstance } from "axios";

/** Disabled connectors must never send customer identifiers to a provider. */
export function createCrmClient(baseURL: string, token?: string): AxiosInstance | undefined {
  // Also disable the placeholder from older .env.example installations.
  if (!token?.trim() || token.trim() === "your_bexio_api_key") return;

  try {
    const url = new URL(baseURL);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      return;
    }
    const timeout = 3000;
    const client = axios.create({
      baseURL: url.href,
      maxRedirects: 0,
      timeout,
      maxContentLength: 1024 * 1024,
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
    });
    // Bound the full request, including DNS and slow response bodies.
    client.interceptors.request.use(config => {
      config.signal ??= AbortSignal.timeout(timeout);
      return config;
    });
    return client;
  } catch {
    // Avoid surfacing a misconfigured URL, which may contain credentials.
    return;
  }
}
