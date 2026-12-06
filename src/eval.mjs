import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT } from "./env.mjs";
import { settle } from "./chit.mjs";
import { compare } from "../scripts/compare.mjs";

const only = process.argv.find((a) => a.startsWith("--case="))?.slice(7);
const CASES = resolve(ROOT, "tests/cases");

const names = readdirSync(CASES).filter((n) => !only || n.includes(only)).sort();
const byKind = {};
let passed = 0;
const t0 = Date.now();
console.log(`Engine check: ${names.length} cases.\n`);
for (const name of names) {
  const e = JSON.parse(readFileSync(join(CASES, name, "expected.json"), "utf8"));
  let fails;
  try { fails = compare(e, settle(join(CASES, name))); } catch (err) { fails = [`crashed: ${err.message}`]; }
  const kind = name.replace(/_\d+$/, "");
  byKind[kind] ??= [0, 0];
  byKind[kind][1]++;
  if (!fails.length) { passed++; byKind[kind][0]++; }
  console.log(`${fails.length ? "FAIL" : "PASS"}  ${name}`);
  for (const x of fails) console.log(`        - ${x}`);
}
console.log("\nBy case type:");
for (const [k, [p, n]] of Object.entries(byKind)) console.log(`  ${k.padEnd(26)} ${p}/${n}`);
console.log(`\nScore: ${passed}/${names.length} cases passed (${Math.round((passed / names.length) * 100)}%) in ${((Date.now() - t0) / 1000).toFixed(2)}s.`);
process.exit(passed === names.length ? 0 : 1);
