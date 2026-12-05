// Small fetch wrapper: timeout, one retry on 429/5xx, and a record of every call
// so the report can show exactly where each number came from.

export interface Fetched<T> {
  url: string; // URL without any key in it
  status: number;
  fetchedAt: string;
  data: T;
}

export async function getJson<T>(
  url: string,
  init: { headers?: Record<string, string>; method?: string; body?: string; timeoutMs?: number } = {},
): Promise<Fetched<T>> {
  const timeoutMs = init.timeoutMs ?? 15000;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: init.method ?? "GET",
        headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
        body: init.body,
        signal: ctl.signal,
      });
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        const wait = Number(res.headers.get("retry-after")) * 1000 || 1500 * (attempt + 1);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      let data: unknown;
      try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
      if (!res.ok) {
        const msg = (data as any)?.status?.error_message ?? (data as any)?.error ?? text.slice(0, 200);
        throw new HttpError(res.status, url, String(msg));
      }
      return { url, status: res.status, fetchedAt: new Date().toISOString(), data: data as T };
    } catch (e) {
      lastErr = e;
      if (e instanceof HttpError) throw e;
      if (attempt === 2) break;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export class HttpError extends Error {
  status: number;
  url: string;
  constructor(status: number, url: string, message: string) {
    super(`HTTP ${status} from ${url}: ${message}`);
    this.status = status;
    this.url = url;
  }
}
