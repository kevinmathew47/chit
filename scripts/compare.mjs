import { inr } from "../src/chit.mjs";
const FIG = ["gross_chit_amount", "discount", "net_chit_amount", "commission", "share_of_discount_per_ticket", "rounding_residue_to_foreman", "total_collections"];

export function compare(e, r) {
  const f = [];
  if (r.status !== e.status) return [`status: expected ${e.status}, got ${r.status}${r.blocking ? ` (${r.blocking.join("; ")})` : ""}`];
  if (e.status === "BLOCKED") {
    const text = r.blocking.join(" ").toLowerCase();
    for (const m of e.blocking_mentions) if (!text.includes(m.toLowerCase())) f.push(`blocking reason should mention "${m}"`);
    return f;
  }
  if (e.decision && r.decision !== e.decision) f.push(`decision: expected ${e.decision}, got ${r.decision}`);
  if (e.tied_tickets) {
    const got = (r.tied ?? []).map((t) => t.ticket_no).sort();
    if (got.join() !== e.tied_tickets.join()) f.push(`tied tickets: expected ${e.tied_tickets}, got ${got}`);
  }
  for (const [no, v] of Object.entries(e.bid_verdicts ?? {})) {
    const b = r.bids.find((x) => x.bid_no === no);
    if (!b) f.push(`bid ${no} missing`);
    else if (b.verdict !== v) f.push(`bid ${no}: expected ${v}, got ${b.verdict}`);
  }
  if (e.status === "SETTLED") {
    if (r.winner.ticket_no !== e.winner_ticket) f.push(`winner: expected ticket ${e.winner_ticket}, got ${r.winner.ticket_no}`);
    for (const k of FIG) if (Math.abs(r.figures[k] - e.figures[k]) > 100) f.push(`${k}: expected ${inr(e.figures[k])}, got ${inr(r.figures[k])}`);
    if (r.payout.status !== e.payout.status) f.push(`payout status: expected ${e.payout.status}, got ${r.payout.status}`);
    if (Math.abs(r.payout.amount - e.payout.amount) > 100) f.push(`payout: expected ${inr(e.payout.amount)}, got ${inr(r.payout.amount)}`);
    if (!r.figures.check_collections_minus_net_equals_commission_plus_residue) f.push("books do not balance");
  }
  const w = (r.warnings ?? []).join(" ").toLowerCase();
  for (const m of e.warning_mentions ?? []) if (!w.includes(m.toLowerCase())) f.push(`warnings should mention "${m}"`);
  return f;
}
