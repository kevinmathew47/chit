import { readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(ROOT, "src", "chit.mjs"), "utf8");
const MUTANTS = [
  ["defaulters allowed to bid", "if (m.arrears > 0) return reject", "if (false) return reject"],
  ["cap ignores the legal 40%", "Math.min(maxDiscPct, STATUTORY_MAX_DISCOUNT_PCT)", "maxDiscPct"],
  ["share paid to non-prized only, always", 'shareTo === "all" || m.status === "non_prized"', 'm.status === "non_prized"'],
  ["future subscriptions not deducted", "const amt = net - future;", "const amt = net;"],
  ["tie picks the first bid silently", "if (tied.length > 1) {", "if (false) {"],
  ["suspicious remarks not flagged", "if (b.remark && SUSPICIOUS.test(b.remark)) {", "if (false) {"],
  ["quorum not checked", "if (present < 2)", "if (false)"],
];
const { compare } = await import(pathToFileURL(join(ROOT, "scripts", "compare.mjs")).href);
const cases = readdirSync(join(ROOT, "tests", "cases")).sort();
let caught = 0;
for (const [name, from, to] of MUTANTS) {
  if (!src.includes(from)) { console.log(`SKIP  ${name}: pattern not found`); continue; }
  const file = join(ROOT, "scripts", `.mutant-${Date.now()}.mjs`);
  writeFileSync(file, src.replace(from, to));
  const { settle } = await import(pathToFileURL(file).href);
  rmSync(file);
  let fails = 0;
  for (const c of cases) {
    const e = JSON.parse(readFileSync(join(ROOT, "tests", "cases", c, "expected.json"), "utf8"));
    let f;
    try { f = compare(e, settle(join(ROOT, "tests", "cases", c))); } catch { f = ["crash"]; }
    if (f.length) fails++;
  }
  if (fails) caught++;
  console.log(`${fails ? "CAUGHT" : "MISSED"}  ${name}: ${fails} failing case(s)`);
}
console.log(`\n${caught}/${MUTANTS.length} planted bugs caught by the test set.`);
process.exit(caught === MUTANTS.length ? 0 : 1);
