#!/usr/bin/env -S node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { CoinGecko } from "./coingecko.ts";
import { renderText, safeCheck, USDC, type CheckInput } from "./guard.ts";
import { logDecision } from "./log.ts";
import { WSOL } from "./solana.ts";

const HELP = `swapguard: check a Solana swap against Coingecko market data before an agent signs it.

  swapguard check --in <mint|SOL|USDC> --out <mint|SOL|USDC> --amount <number> [options]
  swapguard watch <intents.json> [--interval 60] [--once]

Options for check:
  --slippage-bps <n>     default 50
  --max-deviation-bps <n> default 100
  --user <pubkey>        also fetch an unsigned Jupiter transaction when the verdict is not BLOCK
  --json                 print the full report as JSON
  --no-log               do not append to decisions.jsonl

Exit code: 0 ALLOW, 10 WARN, 20 BLOCK, 1 usage error.

Environment: COINGECKO_API_KEY, COINGECKO_PLAN (pro|demo), SOLANA_RPC_URL, JUPITER_API_URL, SWAPGUARD_LOG.`;

const ALIAS: Record<string, string> = { SOL: WSOL, WSOL, USDC };
const mint = (s: string) => ALIAS[s.toUpperCase()] ?? s;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h") return void console.log(HELP);

  if (cmd === "check") {
    const { values } = parseArgs({
      args: rest,
      options: {
        in: { type: "string" }, out: { type: "string" }, amount: { type: "string" },
        "slippage-bps": { type: "string" }, "max-deviation-bps": { type: "string" }, user: { type: "string" },
        json: { type: "boolean" }, "no-log": { type: "boolean" },
      },
    });
    if (!values.in || !values.out || !values.amount) { console.error(HELP); process.exit(1); }
    const input: CheckInput = {
      inputMint: mint(values.in), outputMint: mint(values.out), amount: values.amount,
      slippageBps: values["slippage-bps"] ? Number(values["slippage-bps"]) : undefined,
      userPublicKey: values.user,
      policy: values["max-deviation-bps"] ? { maxDeviationBps: Number(values["max-deviation-bps"]) } : undefined,
    };
    const report = await safeCheck(input);
    if (!values["no-log"]) logDecision(report);
    console.log(values.json ? JSON.stringify(report, null, 2) : renderText(report));
    process.exit(report.verdict === "ALLOW" ? 0 : report.verdict === "WARN" ? 10 : 20);
  }

  if (cmd === "watch") {
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { interval: { type: "string" }, once: { type: "boolean" } } });
    const file = positionals[0];
    if (!file) { console.error(HELP); process.exit(1); }
    const interval = Number(values.interval ?? 60) * 1000;
    const cg = new CoinGecko();
    do {
      const intents: (CheckInput & { name?: string })[] = JSON.parse(readFileSync(file, "utf8")).map((i: CheckInput) => ({
        ...i, inputMint: mint(i.inputMint), outputMint: mint(i.outputMint),
      }));
      for (const it of intents) {
        const r = await safeCheck(it, cg);
        const e = logDecision(r);
        console.log(`${r.checkedAt} ${r.verdict.padEnd(5)} ${it.name ?? `${it.amount} ${it.inputMint.slice(0, 4)}→${it.outputMint.slice(0, 4)}`}  shortfall=${r.numbers.shortfallBps.toFixed(1)}bps  flags=${e.reasons.join(",") || "none"}`);
        // Keyless Coingecko allows only a few calls a minute, so pace the intents.
        if (!cg.hasKey) await new Promise((res) => setTimeout(res, 15000));
      }
      if (values.once) break;
      await new Promise((res) => setTimeout(res, interval));
    } while (true);
    return;
  }
  console.error(HELP);
  process.exit(1);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
