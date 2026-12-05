import { getJson, HttpError, type Fetched } from "./http.ts";

// Coingecko API client. The key is read from the environment and only ever sent
// as a header, never in a URL, a log line or a report.
//   COINGECKO_API_KEY   optional. Without it only the keyless endpoints work.
//   COINGECKO_PLAN      "pro" (default when a key is set, pro-api.coingecko.com)
//                       or "demo" (api.coingecko.com with the demo header).

export interface TokenMarket {
  mint: string;
  usd: number;
  usd24hVol?: number;
  usd24hChangePct?: number;
  marketCapUsd?: number;
  lastUpdatedAt?: string; // ISO
}

export interface PoolLiquidity {
  topPoolName?: string;
  topPoolReserveUsd?: number;
  topPoolVolume24hUsd?: number;
  poolsSeen: number;
}

export class CoinGecko {
  readonly plan: "pro" | "demo" | "keyless";
  private base: string;
  private headers: Record<string, string> = {};

  constructor(opts: { apiKey?: string; plan?: string } = {}) {
    const key = opts.apiKey ?? process.env.COINGECKO_API_KEY;
    const plan = (opts.plan ?? process.env.COINGECKO_PLAN ?? "pro").toLowerCase();
    if (!key) {
      this.plan = "keyless";
      this.base = "https://api.coingecko.com/api/v3";
    } else if (plan === "demo") {
      this.plan = "demo";
      this.base = "https://api.coingecko.com/api/v3";
      this.headers["x-cg-demo-api-key"] = key;
    } else {
      this.plan = "pro";
      this.base = "https://pro-api.coingecko.com/api/v3";
      this.headers["x-cg-pro-api-key"] = key;
    }
  }

  get hasKey(): boolean {
    return this.plan !== "keyless";
  }

  /** USD price, 24h volume and 24h change for Solana mints. Keyless allows one mint per call. */
  async tokenMarkets(mints: string[]): Promise<{ markets: Map<string, TokenMarket>; sources: Fetched<unknown>[] }> {
    const markets = new Map<string, TokenMarket>();
    const sources: Fetched<unknown>[] = [];
    const unique = [...new Set(mints)];
    const batches = this.plan === "pro" ? [unique] : unique.map((m) => [m]);
    for (const batch of batches) {
      const qs = new URLSearchParams({
        contract_addresses: batch.join(","),
        vs_currencies: "usd",
        include_market_cap: "true",
        include_24hr_vol: "true",
        include_24hr_change: "true",
        include_last_updated_at: "true",
      });
      const res = await getJson<Record<string, any>>(`${this.base}/simple/token_price/solana?${qs}`, { headers: this.headers });
      sources.push(res);
      for (const [mint, v] of Object.entries(res.data)) {
        if (!v || typeof v.usd !== "number") continue;
        markets.set(mint, {
          mint,
          usd: v.usd,
          usd24hVol: v.usd_24h_vol,
          usd24hChangePct: v.usd_24h_change,
          marketCapUsd: v.usd_market_cap,
          lastUpdatedAt: v.last_updated_at ? new Date(v.last_updated_at * 1000).toISOString() : undefined,
        });
      }
    }
    return { markets, sources };
  }

  /** Top DEX pool for a Solana token. Needs a key (onchain endpoints are not keyless). */
  async topPool(mint: string): Promise<{ liquidity: PoolLiquidity; source: Fetched<unknown> } | null> {
    if (!this.hasKey) return null;
    try {
      const res = await getJson<any>(`${this.base}/onchain/networks/solana/tokens/${mint}/pools?page=1`, { headers: this.headers });
      const pools: any[] = Array.isArray(res.data?.data) ? res.data.data : [];
      const num = (x: unknown) => (x === undefined || x === null || x === "" ? undefined : Number(x));
      const ranked = pools
        .map((p) => ({ name: p.attributes?.name as string | undefined, reserve: num(p.attributes?.reserve_in_usd), vol: num(p.attributes?.volume_usd?.h24) }))
        .filter((p) => Number.isFinite(p.reserve))
        .sort((a, b) => (b.reserve ?? 0) - (a.reserve ?? 0));
      const top = ranked[0];
      return {
        liquidity: { topPoolName: top?.name, topPoolReserveUsd: top?.reserve, topPoolVolume24hUsd: top?.vol, poolsSeen: pools.length },
        source: res,
      };
    } catch (e) {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403 || e.status === 429)) return null;
      throw e;
    }
  }
}
