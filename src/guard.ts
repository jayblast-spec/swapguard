import { CoinGecko, type PoolLiquidity, type TokenMarket } from "./coingecko.ts";
import { buildUnsignedSwap, getMintInfo, getQuote, WSOL, type JupQuote, type MintInfo } from "./solana.ts";

export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export interface Policy {
  /** Block when the quote returns this much less than Coingecko's market price implies (bps of trade value). */
  maxDeviationBps: number;
  /** Block when Jupiter reports price impact above this (bps). */
  maxPriceImpactBps: number;
  /** Warn when the trade is larger than this share of 24h volume of the thinner token. */
  maxShareOf24hVolume: number;
  /** Warn when the trade is larger than this share of the top pool's reserve (needs an API key). */
  maxShareOfPoolReserve: number;
  /** Warn when the top pool holds less than this in USD (needs an API key). */
  minPoolReserveUsd: number;
  /** Warn when a token's Coingecko price is older than this. */
  maxPriceAgeSeconds: number;
  /** Warn when either token moved more than this in 24h (percent). */
  maxAbs24hChangePct: number;
  /** Mints whose live mint/freeze authority is expected, so it is not flagged. */
  trustedMints: string[];
}

export const DEFAULT_POLICY: Policy = {
  maxDeviationBps: 100,
  maxPriceImpactBps: 100,
  maxShareOf24hVolume: 0.01,
  maxShareOfPoolReserve: 0.01,
  minPoolReserveUsd: 100_000,
  maxPriceAgeSeconds: 600,
  maxAbs24hChangePct: 15,
  trustedMints: [WSOL, USDC, USDT],
};

export interface Evidence {
  id: string;
  label: string;
  value: string | number | boolean | null;
  source: "coingecko" | "jupiter" | "solana-rpc" | "computed";
  url?: string;
  fetchedAt?: string;
}

export type Verdict = "ALLOW" | "WARN" | "BLOCK";

export interface Reason {
  level: "block" | "warn" | "info";
  code: string;
  message: string;
  evidence: string[]; // evidence ids
}

export interface CheckInput {
  inputMint: string;
  outputMint: string;
  /** Human units of the input token, as a decimal string, for example "1.5". */
  amount: string;
  slippageBps?: number;
  policy?: Partial<Policy>;
  /** If set and the verdict is not BLOCK, ask Jupiter for an unsigned transaction for this wallet. */
  userPublicKey?: string;
}

export interface Facts {
  amountIn: number; // human units
  amountOut: number; // human units, from the quote
  priceInUsd: number;
  priceOutUsd: number;
  inMarket: TokenMarket;
  outMarket: TokenMarket;
  inMint: MintInfo;
  outMint: MintInfo;
  priceImpactBps: number;
  pools?: { in?: PoolLiquidity; out?: PoolLiquidity };
  now: number; // ms
}

export interface Evaluation {
  verdict: Verdict;
  reasons: Reason[];
  numbers: {
    tradeValueUsd: number;
    fairAmountOut: number;
    quotedAmountOut: number;
    shortfallBps: number;
    priceImpactBps: number;
  };
}

export function toRaw(amount: string, decimals: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!m) throw new Error(`amount must be a plain decimal number, got "${amount}"`);
  const frac = (m[2] ?? "").padEnd(decimals, "0");
  if ((m[2] ?? "").length > decimals) throw new Error(`amount has more than ${decimals} decimal places for this token`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

export function fromRaw(raw: string | bigint, decimals: number): number {
  const s = BigInt(raw).toString().padStart(decimals + 1, "0");
  return Number(`${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals) || "0"}`);
}

/** Pure decision logic. No network, so it can be tested with fixed inputs. */
export function evaluate(f: Facts, p: Policy): Evaluation {
  const reasons: Reason[] = [];
  const tradeValueUsd = f.amountIn * f.priceInUsd;
  const fairAmountOut = tradeValueUsd / f.priceOutUsd;
  const shortfallBps = ((fairAmountOut - f.amountOut) / fairAmountOut) * 10_000;

  if (shortfallBps > p.maxDeviationBps) {
    reasons.push({
      level: "block",
      code: "QUOTE_BELOW_MARKET",
      message: `The quote returns ${shortfallBps.toFixed(1)} bps less than Coingecko's market price implies. The limit is ${p.maxDeviationBps} bps.`,
      evidence: ["quote_out", "fair_out", "price_in", "price_out"],
    });
  } else if (shortfallBps < -p.maxDeviationBps) {
    reasons.push({
      level: "warn",
      code: "QUOTE_ABOVE_MARKET",
      message: `The quote returns ${(-shortfallBps).toFixed(1)} bps more than the market price implies. A gap this good usually means one of the two prices is stale or the token is thinly priced.`,
      evidence: ["quote_out", "fair_out", "price_in", "price_out"],
    });
  } else if (shortfallBps > p.maxDeviationBps * 0.75) {
    reasons.push({
      level: "warn",
      code: "QUOTE_NEAR_LIMIT",
      message: `The quote is ${shortfallBps.toFixed(1)} bps under market, past 75% of the ${p.maxDeviationBps} bps limit.`,
      evidence: ["quote_out", "fair_out"],
    });
  }

  if (f.priceImpactBps > p.maxPriceImpactBps) {
    reasons.push({
      level: "block",
      code: "PRICE_IMPACT",
      message: `Jupiter reports ${f.priceImpactBps.toFixed(1)} bps of price impact. The limit is ${p.maxPriceImpactBps} bps.`,
      evidence: ["price_impact"],
    });
  }

  for (const side of ["in", "out"] as const) {
    const m = side === "in" ? f.inMarket : f.outMarket;
    const tag = side === "in" ? "input" : "output";
    if (m.usd24hVol !== undefined && m.usd24hVol > 0 && tradeValueUsd / m.usd24hVol > p.maxShareOf24hVolume) {
      reasons.push({
        level: "warn",
        code: "LARGE_VS_VOLUME",
        message: `The trade is ${((tradeValueUsd / m.usd24hVol) * 100).toFixed(2)}% of the ${tag} token's 24h volume.`,
        evidence: ["trade_value", `vol24h_${side}`],
      });
    }
    if (m.usd24hChangePct !== undefined && Math.abs(m.usd24hChangePct) >= p.maxAbs24hChangePct) {
      reasons.push({
        level: "warn",
        code: "VOLATILE_24H",
        message: `The ${tag} token moved ${m.usd24hChangePct.toFixed(1)}% in 24h, so a price taken a minute ago may already be off.`,
        evidence: [`change24h_${side}`],
      });
    }
    if (m.lastUpdatedAt) {
      const age = (f.now - Date.parse(m.lastUpdatedAt)) / 1000;
      if (age > p.maxPriceAgeSeconds) {
        reasons.push({
          level: "warn",
          code: "STALE_PRICE",
          message: `Coingecko's ${tag} price is ${Math.round(age)} seconds old. The limit is ${p.maxPriceAgeSeconds}.`,
          evidence: [`price_age_${side}`],
        });
      }
    }
    const pool = f.pools?.[side];
    if (pool?.topPoolReserveUsd !== undefined) {
      if (pool.topPoolReserveUsd < p.minPoolReserveUsd) {
        reasons.push({
          level: "warn",
          code: "THIN_POOL",
          message: `The deepest pool for the ${tag} token holds $${Math.round(pool.topPoolReserveUsd).toLocaleString("en-US")}, under the $${p.minPoolReserveUsd.toLocaleString("en-US")} floor.`,
          evidence: [`pool_reserve_${side}`],
        });
      } else if (tradeValueUsd / pool.topPoolReserveUsd > p.maxShareOfPoolReserve) {
        reasons.push({
          level: "warn",
          code: "LARGE_VS_POOL",
          message: `The trade is ${((tradeValueUsd / pool.topPoolReserveUsd) * 100).toFixed(2)}% of the deepest pool for the ${tag} token.`,
          evidence: ["trade_value", `pool_reserve_${side}`],
        });
      }
    }
  }

  // Authority checks apply to the token the agent will end up holding.
  const out = f.outMint;
  if (!p.trustedMints.includes(out.mint)) {
    if (out.mintAuthority) {
      reasons.push({
        level: "warn",
        code: "MINT_AUTHORITY_LIVE",
        message: "Someone can still mint more of the output token.",
        evidence: ["out_mint_authority"],
      });
    }
    if (out.freezeAuthority) {
      reasons.push({
        level: "warn",
        code: "FREEZE_AUTHORITY_LIVE",
        message: "Someone can still freeze holders of the output token.",
        evidence: ["out_freeze_authority"],
      });
    }
  }
  if (out.program !== "spl-token" || out.extensions.length > 0) {
    reasons.push({
      level: "warn",
      code: "TOKEN_2022",
      message: `The output token uses the ${out.program} program${out.extensions.length ? ` with extensions: ${out.extensions.join(", ")}` : ""}. Extensions such as transfer fees change what lands in the wallet.`,
      evidence: ["out_program"],
    });
  }

  const verdict: Verdict = reasons.some((r) => r.level === "block") ? "BLOCK" : reasons.some((r) => r.level === "warn") ? "WARN" : "ALLOW";
  return {
    verdict,
    reasons,
    numbers: { tradeValueUsd, fairAmountOut, quotedAmountOut: f.amountOut, shortfallBps, priceImpactBps: f.priceImpactBps },
  };
}

export interface Report {
  checkedAt: string;
  request: { inputMint: string; outputMint: string; amount: string; slippageBps: number };
  policy: Policy;
  verdict: Verdict;
  reasons: Reason[];
  numbers: Evaluation["numbers"];
  route: string[];
  evidence: Evidence[];
  coingeckoPlan: string;
  limitations: string[];
  unsignedTransaction?: { base64: string; lastValidBlockHeight: number; note: string };
  attribution: string;
}

export async function runCheck(input: CheckInput, cg = new CoinGecko()): Promise<Report> {
  const policy: Policy = { ...DEFAULT_POLICY, ...input.policy };
  const slippageBps = input.slippageBps ?? 50;
  const limitations: string[] = [];

  const [inM, outM] = await Promise.all([getMintInfo(input.inputMint), getMintInfo(input.outputMint)]);
  const amountRaw = toRaw(input.amount, inM.info.decimals);
  if (amountRaw <= 0n) throw new Error("amount must be greater than zero");

  const [{ markets, sources: cgSources }, { quote, source: jupSource }] = await Promise.all([
    cg.tokenMarkets([input.inputMint, input.outputMint]),
    getQuote(input.inputMint, input.outputMint, amountRaw, slippageBps),
  ]);
  const inMarket = markets.get(input.inputMint);
  const outMarket = markets.get(input.outputMint);
  if (!inMarket) throw new Error(`Coingecko has no price for the input mint ${input.inputMint}, so there is nothing to compare the quote with. Blocking is the safe choice.`);
  if (!outMarket) throw new Error(`Coingecko has no price for the output mint ${input.outputMint}, so there is nothing to compare the quote with. Blocking is the safe choice.`);

  const pools: Facts["pools"] = {};
  const poolSources: { side: "in" | "out"; src: { url: string; fetchedAt: string } }[] = [];
  if (cg.hasKey) {
    for (const side of ["in", "out"] as const) {
      const mint = side === "in" ? input.inputMint : input.outputMint;
      const r = await cg.topPool(mint);
      if (r) {
        pools[side] = r.liquidity;
        poolSources.push({ side, src: r.source });
      }
    }
  }
  if (!pools.in && !pools.out) {
    limitations.push("Pool depth checks were skipped. Coingecko's onchain endpoints need an API key and none was usable.");
  }

  // Jupiter returns priceImpactPct as a ratio string: "0.0036" is 0.36%, so bps = ratio * 10,000.
  const priceImpactBps = Number(quote.priceImpactPct) * 10_000;
  const facts: Facts = {
    amountIn: Number(input.amount),
    amountOut: fromRaw(quote.outAmount, outM.info.decimals),
    priceInUsd: inMarket.usd,
    priceOutUsd: outMarket.usd,
    inMarket,
    outMarket,
    inMint: inM.info,
    outMint: outM.info,
    priceImpactBps,
    pools,
    now: Date.now(),
  };
  const ev = evaluate(facts, policy);

  const cgUrlFor = (mint: string) => cgSources.find((s) => s.url.includes(mint))?.url ?? cgSources[0]?.url;
  const cgAt = (mint: string) => (cgSources.find((s) => s.url.includes(mint)) ?? cgSources[0])?.fetchedAt;
  const E = (e: Evidence) => e;
  const evidence: Evidence[] = [
    E({ id: "price_in", label: "Input token price (USD)", value: inMarket.usd, source: "coingecko", url: cgUrlFor(input.inputMint), fetchedAt: cgAt(input.inputMint) }),
    E({ id: "price_out", label: "Output token price (USD)", value: outMarket.usd, source: "coingecko", url: cgUrlFor(input.outputMint), fetchedAt: cgAt(input.outputMint) }),
    E({ id: "change24h_in", label: "Input token 24h change (%)", value: inMarket.usd24hChangePct ?? null, source: "coingecko", url: cgUrlFor(input.inputMint), fetchedAt: cgAt(input.inputMint) }),
    E({ id: "change24h_out", label: "Output token 24h change (%)", value: outMarket.usd24hChangePct ?? null, source: "coingecko", url: cgUrlFor(input.outputMint), fetchedAt: cgAt(input.outputMint) }),
    E({ id: "vol24h_in", label: "Input token 24h volume (USD)", value: inMarket.usd24hVol ?? null, source: "coingecko", url: cgUrlFor(input.inputMint), fetchedAt: cgAt(input.inputMint) }),
    E({ id: "vol24h_out", label: "Output token 24h volume (USD)", value: outMarket.usd24hVol ?? null, source: "coingecko", url: cgUrlFor(input.outputMint), fetchedAt: cgAt(input.outputMint) }),
    E({ id: "price_age_in", label: "Input price last updated", value: inMarket.lastUpdatedAt ?? null, source: "coingecko", url: cgUrlFor(input.inputMint), fetchedAt: cgAt(input.inputMint) }),
    E({ id: "price_age_out", label: "Output price last updated", value: outMarket.lastUpdatedAt ?? null, source: "coingecko", url: cgUrlFor(input.outputMint), fetchedAt: cgAt(input.outputMint) }),
    E({ id: "quote_out", label: "Quoted output amount (output token units)", value: facts.amountOut, source: "jupiter", url: jupSource.url, fetchedAt: jupSource.fetchedAt }),
    E({ id: "price_impact", label: "Jupiter price impact (bps)", value: priceImpactBps, source: "jupiter", url: jupSource.url, fetchedAt: jupSource.fetchedAt }),
    E({ id: "fair_out", label: "Output implied by market prices (output token units)", value: ev.numbers.fairAmountOut, source: "computed" }),
    E({ id: "trade_value", label: "Trade value at market price (USD)", value: ev.numbers.tradeValueUsd, source: "computed" }),
    E({ id: "out_mint_authority", label: "Output mint authority", value: outM.info.mintAuthority, source: "solana-rpc", url: outM.source.url, fetchedAt: outM.source.fetchedAt }),
    E({ id: "out_freeze_authority", label: "Output freeze authority", value: outM.info.freezeAuthority, source: "solana-rpc", url: outM.source.url, fetchedAt: outM.source.fetchedAt }),
    E({ id: "out_program", label: "Output token program", value: outM.info.program, source: "solana-rpc", url: outM.source.url, fetchedAt: outM.source.fetchedAt }),
  ];
  for (const { side, src } of poolSources) {
    const p = pools[side]!;
    evidence.push(E({ id: `pool_reserve_${side}`, label: `Deepest pool reserve, ${side === "in" ? "input" : "output"} token (USD)`, value: p.topPoolReserveUsd ?? null, source: "coingecko", url: src.url, fetchedAt: src.fetchedAt }));
  }

  const report: Report = {
    checkedAt: new Date(facts.now).toISOString(),
    request: { inputMint: input.inputMint, outputMint: input.outputMint, amount: input.amount, slippageBps },
    policy,
    verdict: ev.verdict,
    reasons: ev.reasons,
    numbers: ev.numbers,
    route: quote.routePlan.map((r) => `${r.swapInfo.label ?? r.swapInfo.ammKey} ${r.percent}%`),
    evidence,
    coingeckoPlan: cg.plan,
    limitations,
    attribution: "Powered by CoinGecko API (https://www.coingecko.com/en/api). Quotes by Jupiter. Mint data read from Solana.",
  };

  if (input.userPublicKey && ev.verdict !== "BLOCK") {
    const tx = await buildUnsignedSwap(quote as JupQuote, input.userPublicKey);
    report.unsignedTransaction = {
      base64: tx.swapTransactionBase64,
      lastValidBlockHeight: tx.lastValidBlockHeight,
      note: "Unsigned. The wallet owner has to sign and send it. swapguard never holds keys.",
    };
  }
  return report;
}

export function renderText(r: Report): string {
  const n = r.numbers;
  const lines: string[] = [];
  lines.push(`Verdict: ${r.verdict}`);
  lines.push(`Swap: ${r.request.amount} of ${r.request.inputMint} -> ${r.request.outputMint} (slippage ${r.request.slippageBps} bps)`);
  lines.push(`Trade value at market: $${n.tradeValueUsd.toFixed(2)}   quote: ${n.quotedAmountOut}   market-implied: ${n.fairAmountOut.toFixed(6)}`);
  lines.push(`Shortfall vs market: ${n.shortfallBps.toFixed(1)} bps   price impact: ${n.priceImpactBps.toFixed(1)} bps   route: ${r.route.join(" + ")}`);
  if (r.reasons.length === 0) lines.push("No flags.");
  for (const x of r.reasons) lines.push(`  [${x.level}] ${x.code}: ${x.message}  (evidence: ${x.evidence.join(", ")})`);
  for (const l of r.limitations) lines.push(`  note: ${l}`);
  lines.push("Evidence:");
  for (const e of r.evidence) lines.push(`  ${e.id.padEnd(22)} ${String(e.value).padEnd(24)} ${e.source}${e.fetchedAt ? " @ " + e.fetchedAt : ""}`);
  lines.push(r.attribution);
  return lines.join("\n");
}

/** Never throws. If the data needed to verify a swap is missing, the answer is BLOCK, not a crash. */
export async function safeCheck(input: CheckInput, cg = new CoinGecko()): Promise<Report> {
  try {
    return await runCheck(input, cg);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      checkedAt: new Date().toISOString(),
      request: { inputMint: input.inputMint, outputMint: input.outputMint, amount: input.amount, slippageBps: input.slippageBps ?? 50 },
      policy: { ...DEFAULT_POLICY, ...input.policy },
      verdict: "BLOCK",
      reasons: [{ level: "block", code: "UNVERIFIABLE", message: `The swap could not be verified: ${message}`, evidence: [] }],
      numbers: { tradeValueUsd: NaN, fairAmountOut: NaN, quotedAmountOut: NaN, shortfallBps: NaN, priceImpactBps: NaN },
      route: [],
      evidence: [],
      coingeckoPlan: cg.plan,
      limitations: [],
      attribution: "Powered by CoinGecko API (https://www.coingecko.com/en/api).",
    };
  }
}
