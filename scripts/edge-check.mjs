import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { settle, inr } = await import(pathToFileURL(join(ROOT, "src/chit.mjs")).href);
const { independentCheck } = await import(pathToFileURL(join(ROOT, "src/verify.mjs")).href);
const T = join(ROOT, "out", "edge");
rmSync(T, { recursive: true, force: true });

const group = (o = {}) => Object.entries({ group_id: "EDGE", tickets: 5, instalment: 10000, duration_months: 5, auction_month: 3, commission_pct: 5, max_discount_pct: 40, subscribers_present: 3, share_of_discount_to: "all", ...o }).map(([k, v]) => `${k},${v}`).join("\n");
const members = (n = 5, prized = [1, 2], over = {}) => "ticket_no,member_name,status,arrears,security_furnished,deduct_future\n" + Array.from({ length: n }, (_, i) => i + 1).map((t) => [t, `Member ${t}`, prized.includes(t) ? "prized" : "non_prized", over[t]?.arrears ?? 0, over[t]?.security ?? "yes", over[t]?.deduct ?? "no"].join(",")).join("\n");
const bids = (list) => "bid_no,ticket_no,discount,remark\n" + list.map((b, i) => `${i + 1},${b[0]},${b[1]},${b[2] ?? ""}`).join("\n");

const cases = {
  last_month: [group({ auction_month: 5 }), members(5, [1, 2, 3, 4]), bids([[5, 5000]]), (r) => r.status === "SETTLED" && r.payout.amount === 4500000 && r.winner.ticket_no === "5"],
  exact_cap: [group(), members(), bids([[3, 20000], [4, 19000]]), (r) => r.winner?.ticket_no === "3" && r.bids[0].verdict === "VALID"],
  exact_commission: [group(), members(), bids([[3, 2500]]), (r) => r.winner?.ticket_no === "3" && r.figures.share_of_discount_per_ticket === 0],
  one_paisa_over_cap: [group(), members(), bids([[3, "20000.01"], [4, 9000]]), (r) => r.bids[0].verdict === "ABOVE_CAP" && r.winner.ticket_no === "4"],
  paise_amounts: [group({ instalment: "10000.50" }), members(), bids([[3, "7000.25"]]), (r) => r.figures.gross_chit_amount === 5000250 && r.figures.net_chit_amount === 5000250 - 700025],
  empty_bids_header_only: [group(), members(), "bid_no,ticket_no,discount,remark\n", (r) => r.status === "NEEDS_DECISION" && r.decision === "NO_VALID_BID"],
  bids_file_zero_bytes: [group(), members(), "", (r) => r.status === "BLOCKED"],
  members_header_only: [group(), "ticket_no,member_name,status,arrears,security_furnished,deduct_future\n", bids([[3, 9000]]), (r) => r.status === "BLOCKED"],
  identical_duplicate_bids: [group(), members(), bids([[3, 9000], [3, 9000], [4, 8000]]), (r) => r.winner.ticket_no === "3" && r.bids.filter((b) => b.verdict === "SUPERSEDED").length === 1],
  all_bids_one_ticket: [group(), members(), bids([[4, 6000], [4, 9000], [4, 7000]]), (r) => r.winner.ticket_no === "4" && r.figures.discount === 900000],
  negative_and_zero: [group(), members(), bids([[3, -500], [4, 0], [5, 8000]]), (r) => r.bids[0].verdict === "INVALID_AMOUNT" && r.bids[1].verdict === "INVALID_AMOUNT" && r.winner.ticket_no === "5"],
  winner_has_both_security_and_consent: [group(), members(5, [1, 2], { 3: { security: "yes", deduct: "yes" } }), bids([[3, 9000]]), (r) => r.payout.amount === 4100000],
  winner_arrears_paid_zero_text: [group(), members(5, [1, 2], { 3: { arrears: "0.00" } }), bids([[3, 9000]]), (r) => r.winner.ticket_no === "3"],
  big_group_500: [group({ tickets: 500, duration_months: 500, auction_month: 250 }), members(500, Array.from({ length: 249 }, (_, i) => i + 1)), bids(Array.from({ length: 251 }, (_, i) => [i + 250, 300000 + i * 100])), (r) => r.status === "SETTLED" && r.winner.ticket_no === "500"],
  too_many_members_vs_tickets: [group({ tickets: 4 }), members(5), bids([[3, 9000]]), (r) => r.status === "BLOCKED"],
  lot_winner_not_in_tie: [group({ lot_winner_ticket: 5 }), members(), bids([[3, 9000], [4, 9000]]), (r) => r.status === "NEEDS_DECISION"],
  lot_winner_in_tie: [group({ lot_winner_ticket: 4 }), members(), bids([[3, 9000], [4, 9000]]), (r) => r.winner?.ticket_no === "4"],
  share_non_prized_last: [group({ share_of_discount_to: "non_prized", auction_month: 5 }), members(5, [1, 2, 3, 4]), bids([[5, 5000]]), (r) => r.figures.recipients === 1 && r.figures.share_of_discount_per_ticket === 250000],
};

let ok = 0;
for (const [name, [g, m, b, check]] of Object.entries(cases)) {
  const d = join(T, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "group.csv"), g);
  writeFileSync(join(d, "members.csv"), m);
  writeFileSync(join(d, "bids.csv"), b);
  let msg;
  try {
    const r = settle(d);
    if (!check(r)) msg = `unexpected: ${r.status} ${r.decision ?? ""} winner ${r.winner?.ticket_no} payout ${r.payout ? inr(r.payout.amount) : "-"} ${(r.blocking ?? []).join("; ")}`;
    else if (r.status === "SETTLED" && !independentCheck(d, r).agrees) msg = `checker disagrees: ${independentCheck(d, r).problems.join("; ")}`;
  } catch (e) { msg = `CRASH ${e.message}`; }
  if (!msg) ok++;
  console.log(`${msg ? "BREAKS" : "ok    "} ${name}${msg ? ": " + msg : ""}`);
}
console.log(`\n${ok}/${Object.keys(cases).length} logic edge cases correct`);
