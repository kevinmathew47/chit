import { rmSync, existsSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, process.env.OUT_DIR || "out");
if (!existsSync(OUT)) {
  console.log("Nothing to reset: no out/ folder.");
  process.exit(0);
}
const removed = [];
for (const name of ["mock-bank.jsonl", "outbox.log"]) {
  const p = join(OUT, name);
  if (existsSync(p)) { rmSync(p); removed.push(name); }
}
for (const entry of readdirSync(OUT, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  for (const name of ["payout.json", "outbox"]) {
    const p = join(OUT, entry.name, name);
    if (existsSync(p)) { rmSync(p, { recursive: true, force: true }); removed.push(`${entry.name}/${name}`); }
  }
}
console.log(removed.length ? `Cleared the mock bank and outbox (${removed.length} items). Samples can be paid again.` : "The mock bank and outbox were already empty.");
