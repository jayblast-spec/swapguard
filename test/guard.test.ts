import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_POLICY, evaluate, fromRaw, toRaw, type Facts } from "../src/guard.ts";

const mintInfo = (mint: string, over: Partial<Facts["outMint"]> = {}) => ({
  mint, decimals: 6, supplyRaw: "1", mintAuthority: null, freezeAuthority: null, program: "spl-token", extensions: [], ...over,
});
const now = Date.parse("2026-12-05T12:00:00Z");
const fresh = "2026-12-05T11:59:30.000Z";

function facts(over: Partial<Facts> = {}): Facts {
  return {
    amountIn: 1, amountOut: 99.8, priceInUsd: 100, priceOutUsd: 1,
    inMarket: { mint: "IN", usd: 100, usd24hVol: 1e9, usd24hChangePct: 1, lastUpdatedAt: fresh },
    outMarket: { mint: "OUT", usd: 1, usd24hVol: 1e9, usd24hChangePct: 0.1, lastUpdatedAt: fresh },
    inMint: mintInfo("IN"), outMint: mintInfo("OUT"), priceImpactBps: 2, now, ...over,
  };
}

test("toRaw and fromRaw handle decimals exactly", () => {
  assert.equal(toRaw("1.5", 9), 1_500_000_000n);
  assert.equal(toRaw("0.000001", 6), 1n);
  assert.equal(toRaw("12", 0), 12n);
  assert.throws(() => toRaw("1.1234567", 6));
  assert.throws(() => toRaw("-1", 6));
  assert.throws(() => toRaw("1e3", 6));
  assert.equal(fromRaw(1_500_000_000n, 9), 1.5);
  assert.equal(fromRaw("1", 6), 0.000001);
});

test("a quote within 20 bps of market is allowed", () => {
  const r = evaluate(facts(), DEFAULT_POLICY);
  assert.equal(r.verdict, "ALLOW");
  assert.ok(Math.abs(r.numbers.shortfallBps - 20) < 0.01);
});

test("a quote 3% under market is blocked", () => {
  const r = evaluate(facts({ amountOut: 97 }), DEFAULT_POLICY);
  assert.equal(r.verdict, "BLOCK");
  assert.ok(r.reasons.some((x) => x.code === "QUOTE_BELOW_MARKET"));
});

test("high price impact blocks even when the market gap is small", () => {
  const r = evaluate(facts({ priceImpactBps: 250 }), DEFAULT_POLICY);
  assert.equal(r.verdict, "BLOCK");
  assert.ok(r.reasons.some((x) => x.code === "PRICE_IMPACT"));
});

test("a quote far above market warns instead of celebrating", () => {
  const r = evaluate(facts({ amountOut: 105 }), DEFAULT_POLICY);
  assert.equal(r.verdict, "WARN");
  assert.ok(r.reasons.some((x) => x.code === "QUOTE_ABOVE_MARKET"));
});

test("stale price warns", () => {
  const stale = { mint: "OUT", usd: 1, usd24hVol: 1e9, usd24hChangePct: 0, lastUpdatedAt: "2026-12-05T11:30:00.000Z" };
  const r = evaluate(facts({ outMarket: stale }), DEFAULT_POLICY);
  assert.ok(r.reasons.some((x) => x.code === "STALE_PRICE"));
  assert.equal(r.verdict, "WARN");
});

test("trade that is large against 24h volume warns", () => {
  const r = evaluate(facts({ amountIn: 200_000, amountOut: 19_960_000 }), DEFAULT_POLICY);
  assert.ok(r.reasons.some((x) => x.code === "LARGE_VS_VOLUME"));
});

test("live mint and freeze authority on an untrusted output token warn", () => {
  const r = evaluate(facts({ outMint: mintInfo("OUT", { mintAuthority: "A", freezeAuthority: "B" }) }), DEFAULT_POLICY);
  const codes = r.reasons.map((x) => x.code);
  assert.ok(codes.includes("MINT_AUTHORITY_LIVE") && codes.includes("FREEZE_AUTHORITY_LIVE"));
});

test("trusted mints are not flagged for authorities", () => {
  const r = evaluate(facts({ outMint: mintInfo("OUT", { mintAuthority: "A", freezeAuthority: "B" }) }), { ...DEFAULT_POLICY, trustedMints: ["OUT"] });
  assert.equal(r.verdict, "ALLOW");
});

test("token-2022 extensions warn", () => {
  const r = evaluate(facts({ outMint: mintInfo("OUT", { program: "spl-token-2022", extensions: ["transferFeeConfig"] }) }), DEFAULT_POLICY);
  assert.ok(r.reasons.some((x) => x.code === "TOKEN_2022"));
});

test("thin pool warns and a big share of the pool warns", () => {
  const thin = evaluate(facts({ pools: { out: { topPoolReserveUsd: 20_000, poolsSeen: 1 } } }), DEFAULT_POLICY);
  assert.ok(thin.reasons.some((x) => x.code === "THIN_POOL"));
  const share = evaluate(facts({ amountIn: 50, amountOut: 4990, pools: { out: { topPoolReserveUsd: 300_000, poolsSeen: 3 } } }), DEFAULT_POLICY);
  assert.ok(share.reasons.some((x) => x.code === "LARGE_VS_POOL"));
});

test("every evidence id a reason points to is one the report builds", async () => {
  const known = new Set([
    "price_in", "price_out", "change24h_in", "change24h_out", "vol24h_in", "vol24h_out", "price_age_in", "price_age_out",
    "quote_out", "price_impact", "fair_out", "trade_value", "out_mint_authority", "out_freeze_authority", "out_program",
    "pool_reserve_in", "pool_reserve_out",
  ]);
  const r = evaluate(
    facts({ amountOut: 90, priceImpactBps: 500, outMint: mintInfo("OUT", { mintAuthority: "A", freezeAuthority: "B", program: "spl-token-2022", extensions: ["x"] }),
      pools: { in: { topPoolReserveUsd: 10, poolsSeen: 1 }, out: { topPoolReserveUsd: 10, poolsSeen: 1 } } }),
    DEFAULT_POLICY,
  );
  for (const reason of r.reasons) for (const id of reason.evidence) assert.ok(known.has(id), `${reason.code} cites unknown evidence ${id}`);
});
