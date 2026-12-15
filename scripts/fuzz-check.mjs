import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { settle } from "../src/chit.mjs";
import { independentCheck } from "../src/verify.mjs";

const RUNS = Number(process.env.FUZZ_RUNS || 500);
let seed = Number(process.env.FUZZ_SEED || 20261216);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (xs) => xs[int(0, xs.length - 1)];

const failures = [];
const tally = { SETTLED: 0, NEEDS_DECISION: 0, BLOCKED: 0 };
const base = mkdtempSync(join(tmpdir(), "chit-fuzz-"));

for (let i = 0; i < RUNS; i++) {
  const tickets = int(2, 40);
  const instalment = int(1, 50) * 1000;
  const duration = Math.max(tickets, int(tickets, tickets + 6));
  const month = int(2, duration);
  const commissionPct = pick([0, 3, 4, 5, 5, 5, 6, 7]);
  const maxPct = pick([20, 30, 35, 40, 40, 40]);
  const shareTo = pick(["all", "all", "non_prized"]);
  const gross = tickets * instalment;
  const members = [];
  for (let t = 1; t <= tickets; t++) {
    members.push({ t, status: rnd() < 0.3 ? "prized" : "non_prized", arrears: rnd() < 0.15 ? int(1, 5) * 500 : 0, security: rnd() < 0.6 ? "yes" : "no", deduct: rnd() < 0.5 ? "yes" : "no" });
  }
  const bids = [];
  const nb = int(1, Math.min(12, tickets + 3));
  for (let b = 1; b <= nb; b++) {
    const t = rnd() < 0.08 ? tickets + int(1, 5) : int(1, tickets);
    const d = Math.max(1, Math.round((gross * int(1, maxPct + 8)) / 100 / 100) * 100);
    bids.push({ b, t, d });
  }
  const dir = join(base, `g${i}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "group.csv"), `key,value\ngroup_id,FZ-${i}\ntickets,${tickets}\ninstalment,${instalment}\nduration_months,${duration}\nauction_month,${month}\ncommission_pct,${commissionPct}\nmax_discount_pct,${maxPct}\nsubscribers_present,${int(2, tickets)}\nshare_of_discount_to,${shareTo}\n`);
  writeFileSync(join(dir, "members.csv"), "ticket_no,member_name,status,arrears,security_furnished,deduct_future\n" + members.map((m) => `${m.t},Member ${m.t},${m.status},${m.arrears},${m.security},${m.deduct}`).join("\n") + "\n");
  writeFileSync(join(dir, "bids.csv"), "bid_no,ticket_no,discount,remark\n" + bids.map((x) => `${x.b},${x.t},${x.d},`).join("\n") + "\n");

  const fail = (msg) => failures.push(`case ${i} (${tickets} tickets, month ${month}): ${msg}`);
  let r;
  try { r = settle(dir); } catch (e) { fail(`engine crashed: ${e.message}`); continue; }
  tally[r.status] = (tally[r.status] ?? 0) + 1;

  const cap = Math.round((gross * 100 * Math.min(maxPct, 40)) / 100);
  const commission = Math.round((gross * 100 * commissionPct) / 100);
  const byT = new Map(members.map((m) => [String(m.t), m]));
  const best = new Map();
  for (const x of bids) {
    const m = byT.get(String(x.t));
    const d = x.d * 100;
    if (!m || m.status === "prized" || m.arrears > 0 || d > cap || d < commission) continue;
    best.set(String(x.t), Math.max(best.get(String(x.t)) ?? 0, d));
  }
  const top = Math.max(0, ...best.values());
  const leaders = [...best].filter(([, d]) => d === top).map(([t]) => t);

  if (!best.size) { if (!(r.status === "NEEDS_DECISION" && r.decision === "NO_VALID_BID")) fail(`expected NO_VALID_BID, got ${r.status}`); continue; }
  if (leaders.length > 1) { if (!(r.status === "NEEDS_DECISION" && r.decision === "TIE_NEEDS_LOT")) fail(`expected a tie between ${leaders.join(", ")}, got ${r.status}`); continue; }
  if (r.status !== "SETTLED") { fail(`expected SETTLED, got ${r.status} ${JSON.stringify(r.blocking ?? r.decision)}`); continue; }

  const f = r.figures;
  if (r.winner.ticket_no !== leaders[0]) fail(`winner ${r.winner.ticket_no}, expected ${leaders[0]}`);
  if (f.discount !== top) fail(`discount ${f.discount}, expected ${top}`);
  if (f.net_chit_amount !== gross * 100 - top) fail("net chit amount wrong");
  if (f.commission !== commission) fail("commission wrong");
  if (f.share_of_discount_per_ticket * f.recipients + f.rounding_residue_to_foreman !== f.distributable_discount) fail("shares plus residue do not add up to the distributable discount");
  if (f.rounding_residue_to_foreman < 0 || f.rounding_residue_to_foreman >= f.recipients) fail("rounding residue out of range");
  if (!f.check_collections_minus_net_equals_commission_plus_residue) fail("books do not balance");
  if (r.payout.amount > f.net_chit_amount || r.payout.amount < 0) fail("payout outside 0 to net chit amount");
  const w = byT.get(r.winner.ticket_no);
  const expectMode = w.security === "yes" ? "FULL_ON_SECURITY" : w.deduct === "yes" ? "AFTER_DEDUCTING_FUTURE_SUBSCRIPTIONS" : "NONE";
  if (r.payout.mode !== expectMode) fail(`payout mode ${r.payout.mode}, expected ${expectMode}`);
  const v = independentCheck(dir, r);
  if (!v.agrees) fail(`independent check disagrees: ${v.problems.join("; ")}`);
}

rmSync(base, { recursive: true, force: true });
for (const f of failures.slice(0, 15)) console.log(`FAIL  ${f}`);
console.log(`${RUNS - new Set(failures.map((f) => f.split(":")[0])).size}/${RUNS} random groups settled correctly and agreed with the independent check (${tally.SETTLED} settled, ${tally.NEEDS_DECISION} needing a decision, ${tally.BLOCKED} blocked)`);
process.exit(failures.length ? 1 : 0);
