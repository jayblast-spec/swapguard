# Demo video script (target 2:30, limit 3:00)

Record the terminal at a readable font size. Speak in your own words; this is a guide to the order and the facts, not text to read out.

0:00  Problem. An agent that can move funds needs a check on its swaps that does not come from the same place as the quote.
0:20  Run `node src/cli.ts check --in SOL --out USDC --amount 1`. Point at the verdict, the shortfall against market, and the evidence table with its sources and timestamps.
0:55  Explain the WARN. Say what it was on the day you record (read the output, do not guess).
1:15  Run the 5,000 SOL to BONK check. Show BLOCK, and that Jupiter's price impact and the Coingecko comparison agree.
1:50  Show the MCP server. Run the Claude or Cursor config from the README, ask the agent to swap, and show it calling `check_swap` and obeying the verdict.
2:10  Point at the pool reserve lines in the evidence table (they appear when a Coingecko key is set).
2:25  Show `decisions.jsonl` and the report hash. Mention that nothing is signed and no key is held.
2:40  Say where Coingecko and Solana are used, and what is not done yet (pool depth needs the key, no automatic execution).

Upload to YouTube (unlisted is fine, it must open for anyone with the link), Loom or X.
