import { getJson, type Fetched } from "./http.ts";

export const WSOL = "So11111111111111111111111111111111111111112";

export interface MintInfo {
  mint: string;
  decimals: number;
  supplyRaw: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  program: string;
  /** Token-2022 mints can carry extensions (transfer fees, hooks). We only flag that they exist. */
  extensions: string[];
}

const envOr = (name: string, fallback: string) => {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
};
const RPC = () => envOr("SOLANA_RPC_URL", "https://api.mainnet-beta.solana.com");

/** Reads the mint account straight from Solana: decimals, supply, and whether anyone can still mint or freeze. */
export async function getMintInfo(mint: string): Promise<{ info: MintInfo; source: Fetched<unknown> }> {
  const res = await getJson<any>(RPC(), {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [mint, { encoding: "jsonParsed" }] }),
  });
  const value = res.data?.result?.value;
  const parsed = value?.data?.parsed;
  if (!value || parsed?.type !== "mint") throw new Error(`${mint} is not an SPL token mint on the cluster ${RPC()}`);
  const i = parsed.info;
  return {
    info: {
      mint,
      decimals: i.decimals,
      supplyRaw: String(i.supply),
      mintAuthority: i.mintAuthority ?? null,
      freezeAuthority: i.freezeAuthority ?? null,
      program: value.data.program,
      extensions: Array.isArray(i.extensions) ? i.extensions.map((x: any) => String(x.extension)) : [],
    },
    // Do not leak a private RPC URL (they often carry a key in the path) into reports.
    source: { ...res, url: RPC() === "https://api.mainnet-beta.solana.com" ? RPC() : "custom SOLANA_RPC_URL" },
  };
}

export interface JupQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  priceImpactPct: string;
  contextSlot: number;
  routePlan: { swapInfo: { label?: string; ammKey: string }; percent: number }[];
  [k: string]: unknown;
}

const JUP = () => envOr("JUPITER_API_URL", "https://lite-api.jup.ag");

export async function getQuote(inputMint: string, outputMint: string, amountRaw: bigint, slippageBps: number) {
  const qs = new URLSearchParams({ inputMint, outputMint, amount: amountRaw.toString(), slippageBps: String(slippageBps) });
  const url = `${JUP()}/swap/v1/quote?${qs}`;
  const res = await getJson<JupQuote>(url);
  return { quote: res.data, source: res };
}

/** Asks Jupiter for an unsigned swap transaction. Nothing is signed or sent. */
export async function buildUnsignedSwap(quote: JupQuote, userPublicKey: string) {
  const res = await getJson<{ swapTransaction: string; lastValidBlockHeight: number }>(`${JUP()}/swap/v1/swap`, {
    method: "POST",
    body: JSON.stringify({ quoteResponse: quote, userPublicKey, wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true }),
    timeoutMs: 25000,
  });
  return { swapTransactionBase64: res.data.swapTransaction, lastValidBlockHeight: res.data.lastValidBlockHeight, source: res };
}
