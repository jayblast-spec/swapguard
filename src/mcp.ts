#!/usr/bin/env -S node
// A minimal MCP server over stdio (JSON-RPC 2.0, newline-delimited). One tool: check_swap.
// An agent calls it before it signs a swap and obeys the verdict.
import { createInterface } from "node:readline";
import { renderText, safeCheck, USDC, type CheckInput } from "./guard.ts";
import { logDecision } from "./log.ts";
import { WSOL } from "./solana.ts";

const ALIAS: Record<string, string> = { SOL: WSOL, WSOL, USDC };
const mint = (s: string) => ALIAS[String(s).toUpperCase()] ?? s;

const TOOL = {
  name: "check_swap",
  description:
    "Compare a Jupiter swap quote on Solana with Coingecko market prices before signing. Returns ALLOW, WARN or BLOCK, the reasons, and the source and time of every figure. Do not sign a swap when the verdict is BLOCK.",
  inputSchema: {
    type: "object",
    properties: {
      input_mint: { type: "string", description: "Mint address of the token being sold, or SOL / USDC." },
      output_mint: { type: "string", description: "Mint address of the token being bought, or SOL / USDC." },
      amount: { type: "string", description: "Amount of the input token in human units, for example \"1.5\"." },
      slippage_bps: { type: "number", description: "Slippage tolerance in basis points. Default 50." },
      max_deviation_bps: { type: "number", description: "Largest accepted gap to market price in basis points. Default 100." },
      user_public_key: { type: "string", description: "Optional wallet address. If given and the verdict is not BLOCK, an unsigned transaction is returned." },
    },
    required: ["input_mint", "output_mint", "amount"],
  },
};

function send(msg: unknown) { process.stdout.write(JSON.stringify(msg) + "\n"); }

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req: any;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "swapguard", version: "0.1.0" } } });
  }
  if (method === "notifications/initialized" || (id === undefined && method)) return;
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: [TOOL] } });
  if (method === "tools/call") {
    if (params?.name !== TOOL.name) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool ${params?.name}` } });
    const a = params.arguments ?? {};
    const input: CheckInput = {
      inputMint: mint(a.input_mint), outputMint: mint(a.output_mint), amount: String(a.amount),
      slippageBps: a.slippage_bps, userPublicKey: a.user_public_key,
      policy: a.max_deviation_bps !== undefined ? { maxDeviationBps: Number(a.max_deviation_bps) } : undefined,
    };
    const report = await safeCheck(input);
    logDecision(report);
    return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: renderText(report) }, { type: "text", text: JSON.stringify(report) }], isError: false } });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
});
