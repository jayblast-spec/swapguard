# swapguard

A pre-trade check for Solana agents. Before an agent signs a swap, swapguard asks Jupiter for the quote, asks Coingecko what the two tokens are worth, reads the output token's mint straight from Solana, and answers ALLOW, WARN or BLOCK. Every number in the answer comes with the source it was read from and the time it was read.

I built it because an agent that can move funds by itself needs a second opinion that does not come from the same place as the quote. A DEX route can look fine to the agent that asked for it and still be well off the market price, because a pool is thin, a price is stale, or the token is not what its name suggests. Coingecko's market data is that second opinion.

Built for the AI Agents track of the Long Tail hackathon (Coingecko API and Superteam), December 2026. Everything in this repository was written from 1 December.

![A swap that gets a WARN on a volatile day](docs/screenshots/1-check-sol-usdc.png)

## Try it

Needs Node.js 22.18 or newer. There are no dependencies to install.

```
git clone <this repo>
cd swapguard
cp .env.example .env      # then add COINGECKO_API_KEY, or leave it empty to run keyless
export $(grep -v '^#' .env | xargs)   # optional

node src/cli.ts check --in SOL --out USDC --amount 1
node src/cli.ts check --in SOL --out DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 --amount 5000
npm test
```

`SOL` and `USDC` are shortcuts for their mint addresses. Anything else is a mint address.

Exit codes are 0 for ALLOW, 10 for WARN and 20 for BLOCK, so a shell script or another agent can branch on the result without parsing text. Add `--json` for the full report.

![A swap that is blocked](docs/screenshots/2-check-block-bonk.png)

## Three ways to run it

1. CLI. `swapguard check ...` for one swap.
2. MCP server. `node src/mcp.ts` speaks MCP over stdio and exposes one tool, `check_swap`. Point any MCP client at it and tell the agent not to sign when the verdict is BLOCK.
3. Watcher. `node src/cli.ts watch intents.example.json --interval 60` re-checks a list of planned swaps on a timer and logs each verdict. Use `--once` for a single pass.

Claude Desktop style config for the MCP server:

```json
{
  "mcpServers": {
    "swapguard": {
      "command": "node",
      "args": ["/path/to/swapguard/src/mcp.ts"],
      "env": { "COINGECKO_API_KEY": "your key here" }
    }
  }
}
```

If you pass `--user <wallet address>` (or `user_public_key` to the tool) and the verdict is not BLOCK, swapguard asks Jupiter for an unsigned transaction and returns it. It never holds a key and never signs. The wallet owner or the agent's own signer does that.

Every decision is appended to `decisions.jsonl` with a SHA-256 of the full report, so a later audit can check that a logged verdict matches the report that produced it.

## How Coingecko API is used

Coingecko data is the reference price, so the product does not work without it.

- `GET /simple/token_price/solana` gives the USD price, 24h volume, 24h change, market cap and last-updated time for both mints. With a key one request covers both mints. Keyless, the API allows one contract address per call, so swapguard makes two calls.
- `GET /onchain/networks/solana/tokens/{mint}/pools` gives the deepest DEX pool for each token and its reserve in USD. This needs an API key. Without one, the pool checks are skipped and the report says so under `limitations`.

What the numbers decide:

| Check | Default | Result |
| --- | --- | --- |
| Quote against market price | more than 100 bps below | BLOCK |
| Quote above market price | more than 100 bps above | WARN (one of the prices is probably stale) |
| Jupiter price impact | above 100 bps | BLOCK |
| Trade against 24h volume | above 1% | WARN |
| 24h move of either token | 15% or more | WARN |
| Coingecko price age | older than 10 minutes | WARN |
| Deepest pool reserve | under $100,000, or trade above 1% of it | WARN |

All limits can be changed through the policy object. The pure decision function is `evaluate()` in `src/guard.ts` and is covered by unit tests with fixed inputs.

Auth follows Coingecko's documentation: the key goes in the `x-cg-pro-api-key` header (or `x-cg-demo-api-key` for a Demo key) and never in a URL. It is not written to reports or logs.

Every report and every text output carries a "Powered by CoinGecko API" line linking to https://www.coingecko.com/en/api, which is one of the text forms in [Coingecko's attribution guide](https://brand.coingecko.com/resources/attribution-guide). This README ends with the same credit.

## How Solana is used

- Mint accounts are read from Solana with `getAccountInfo` (jsonParsed). That gives decimals, so amounts are converted exactly, and it shows whether a mint authority or freeze authority is still live and whether the token uses Token-2022 extensions. WSOL, USDC and USDT are trusted by default so their authorities are not flagged. Add mints to `trustedMints` to extend that.
- Swap routes and quotes come from Jupiter's Solana swap API, and the unsigned transaction is a Jupiter-built Solana transaction.
- The watcher is meant to sit between an agent's decision and its signer on Solana mainnet.

## What was tested, and what was not

First run on 5 December 2026 against live endpoints with no API key. A second run the same day used a Coingecko Analyst key against the Pro API (`COINGECKO_PLAN=pro`):

- SOL to USDC, 1 and 2 SOL: WARN on the day, because SOL had moved about 16% in 24h (about 20% in the earlier keyless run). The gap to market was roughly 20 to 50 bps across runs, inside the default 100 bps limit.
- SOL to BONK, 5,000 SOL: blocked. With the key, Jupiter reported about 3,633 bps of price impact and the Coingecko comparison independently showed about 3,638 bps, so the two checks agree. The pool-depth check also warned: the trade was about 164% of the deepest BONK pool's reserve.
- Pool depth: with the key, `GET /onchain/networks/solana/tokens/{mint}/pools` returned usable reserves. On the 1 SOL to USDC check the report listed deepest-pool reserves of about $1.78B for SOL and $9.83B for USDC, and `limitations` was empty. Without a key the same calls return 401 and the report notes that the pool checks were skipped.
- The MCP server was driven by hand over stdio for `initialize`, `tools/list` and `tools/call`. `watch --once` against `intents.example.json` also ran with the key.
- 13 unit tests pass (`npm test`).

Blank `SOLANA_RPC_URL` or `JUPITER_API_URL` values, the kind `.env.example` leaves empty, are now treated as unset so the public defaults still apply.

Limits worth knowing about. Coingecko prices are aggregated and can lag a fast market, which is why the stale-price and 24h-move checks exist. A WARN is a prompt to look, not proof of a problem. A clean ALLOW does not mean a token is safe to hold, only that this quote is close to the market. swapguard does not give financial advice and does not execute trades.

## Layout

```
src/guard.ts       decision logic, the report, and the orchestration
src/coingecko.ts   Coingecko client
src/solana.ts      Solana RPC mint reads, Jupiter quote and unsigned swap
src/cli.ts         check and watch commands
src/mcp.ts         MCP server over stdio
src/log.ts         decision log
test/              unit tests and an MCP smoke test
docs/samples/      real output from the runs described above
```

## Licence

MIT.

Powered by [CoinGecko API](https://www.coingecko.com/en/api).
