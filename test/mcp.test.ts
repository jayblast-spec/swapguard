import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

test("mcp server lists its tool and rejects unknown ones", async () => {
  const p = spawn("node", ["src/mcp.ts"], { stdio: ["pipe", "pipe", "inherit"] });
  const lines: any[] = [];
  let buf = "";
  p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (o: unknown) => p.stdin.write(JSON.stringify(o) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nope", arguments: {} } });
  await new Promise((r) => setTimeout(r, 1200));
  p.kill();
  const by = (id: number) => lines.find((l) => l.id === id);
  assert.equal(by(1).result.serverInfo.name, "swapguard");
  assert.equal(by(2).result.tools[0].name, "check_swap");
  assert.ok(by(3).error);
});
