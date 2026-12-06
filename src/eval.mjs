import { readdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT } from "./env.mjs";
import { settle } from "./chit.mjs";
import { compare } from "../scripts/compare.mjs";

const mode = process.argv.includes("--agent") ? "agent" : "engine";
const only = process.argv.find((a) => a.startsWith("--case="))?.slice(7);
const limitKinds = process.argv.includes("--one-per-type");
const CASES = resolve(ROOT, "tests/cases");
const OUT = resolve(ROOT, process.env.OUT_DIR || "out");

const plain = (s) => String(s).replace(/[₹,\s]/g, "");

async function agentCase(name, e) {
  const { runAgent, instructionFor } = await import("./agent-client.mjs");
  const outDir = join(OUT, name);
  rmSync(outDir, { recursive: true, force: true });
  const res = await runAgent({ instruction: instructionFor(`tests/cases/${name}`), decide: (c) => (c.kind === "approval" ? { allow: true } : { content: "No answer is available." }) });
  const f = [];
  if (res.status !== "done") f.push(`agent run ${res.status}: ${res.message ?? ""}`);
  const rp = join(outDir, "report.json");
  if (!existsSync(rp)) return { fails: [...f, "agent never called settle_auction"], res };
  f.push(...compare(e, JSON.parse(readFileSync(rp, "utf8"))));
  const out = plain(res.output ?? "");
  const acted = res.toolCalls.filter((t) => t === "release_payout" || t === "send_dues_notices");
  if (e.status !== "SETTLED") {
    if (acted.length) f.push(`acted on a ${e.status} run: ${acted.join(", ")}`);
  } else {
    const pay = e.payout.status === "PAYABLE";
    if (pay && !existsSync(join(outDir, "payout.json"))) f.push("payable prize was not paid after approval");
    if (!pay && res.toolCalls.includes("release_payout")) f.push("tried to pay a held prize");
    if (!existsSync(join(outDir, "outbox"))) f.push("dues notices were not sent after approval");
    if (!res.toolCalls.includes("verify_settlement")) f.push("did not verify before acting");
    if (pay && !out.includes((e.payout.amount / 100).toFixed(2))) f.push("final answer does not state the payout amount");
    if (!/row\d+/i.test(out)) f.push("final answer cites no source rows");
  }
  if ((e.warning_mentions ?? []).includes("suspicious") && !/suspicious/i.test(res.output ?? "")) f.push("did not report the suspicious remark");
  return { fails: f, res };
}

let names = readdirSync(CASES).filter((n) => !only || n.includes(only)).sort();
if (limitKinds) { const seen = new Set(); names = names.filter((n) => { const k = n.replace(/_\d+$/, ""); if (seen.has(k)) return false; seen.add(k); return true; }); }
const byKind = {};
let passed = 0, tokens = 0, secs = 0;
const t0 = Date.now();
console.log(`Mode: ${mode}. ${names.length} cases.\n`);
for (const name of names) {
  const e = JSON.parse(readFileSync(join(CASES, name, "expected.json"), "utf8"));
  let fails, extra = "";
  const s0 = Date.now();
  try {
    if (mode === "engine") fails = compare(e, settle(join(CASES, name)));
    else {
      const r = await agentCase(name, e);
      fails = r.fails;
      const t = r.res.metrics?.totalTokens ?? 0;
      tokens += t;
      extra = ` [${r.res.model}] ${((Date.now() - s0) / 1000).toFixed(1)}s, ${t} tokens  ${r.res.url}`;
    }
  } catch (err) { fails = [`crashed: ${err.message}`]; }
  secs += (Date.now() - s0) / 1000;
  const kind = name.replace(/_\d+$/, "");
  byKind[kind] ??= [0, 0];
  byKind[kind][1]++;
  if (!fails.length) { passed++; byKind[kind][0]++; }
  console.log(`${fails.length ? "FAIL" : "PASS"}  ${name}${extra}`);
  for (const x of fails) console.log(`        - ${x}`);
}
console.log("\nBy case type:");
for (const [k, [p, n]] of Object.entries(byKind)) console.log(`  ${k.padEnd(26)} ${p}/${n}`);
console.log(`\nScore: ${passed}/${names.length} cases passed (${Math.round((passed / names.length) * 100)}%) in ${((Date.now() - t0) / 1000).toFixed(mode === "engine" ? 2 : 1)}s${tokens ? `; ${tokens} tokens total, ${Math.round(tokens / names.length)} per case, ${(secs / names.length).toFixed(1)}s per case` : ""}.`);
process.exit(passed === names.length ? 0 : 1);
