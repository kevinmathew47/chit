import { inr } from "./chit.mjs";

const VERDICT = {
  VALID: "valid",
  SUPERSEDED: "superseded by a higher bid from the same ticket",
  INVALID_AMOUNT: "rejected: not a valid amount",
  UNKNOWN_TICKET: "rejected: ticket not in the register",
  PRIZED_SUBSCRIBER: "rejected: already a prized subscriber",
  DEFAULTING_SUBSCRIBER: "rejected: defaulting subscriber",
  ABOVE_CAP: "rejected: above the discount cap",
  BELOW_COMMISSION: "rejected: below the foreman's commission",
};

export function markdownReport(runId, r) {
  const L = [`# Chit auction settlement: ${runId}`, ""];
  if (r.status === "BLOCKED") {
    L.push("**Status: stopped.** Nothing was paid and no notice was sent.", "", ...r.blocking.map((b) => `- ${b}`));
    return L.join("\n") + "\n";
  }
  const g = r.group;
  L.push(`Group ${g.group_id}, month ${g.auction_month} of ${g.duration_months}, ${g.tickets} tickets of ${inr(g.instalment)}.`, "");
  if (r.status === "NEEDS_DECISION") L.push(`**Status: decision needed.** ${r.message}`, "");
  if (r.status === "SETTLED") {
    const f = r.figures;
    L.push("| Figure | Amount | Source |", "|---|---:|---|",
      `| Gross chit amount | ${inr(f.gross_chit_amount)} | ${g.sources.gross_chit_amount} |`,
      `| Winning discount (ticket ${r.winner.ticket_no}, ${r.winner.member_name}) | ${inr(f.discount)} | ${r.winner.source} |`,
      `| Net chit amount | ${inr(f.net_chit_amount)} | gross minus discount |`,
      `| Foreman's commission (${g.commission_pct}%) | ${inr(f.commission)} | ${g.sources.commission} |`,
      `| Share of discount per ticket (${f.recipients} tickets) | ${inr(f.share_of_discount_per_ticket)} | (discount minus commission) ÷ tickets |`,
      `| Rounding left to the foreman | ${inr(f.rounding_residue_to_foreman)} | |`,
      `| Total collections this month | ${inr(f.total_collections)} | members.csv |`,
      `| Payout to the winner | ${inr(r.payout.amount)} (${r.payout.status}) | ${r.payout.reason} |`, "");
  }
  L.push("## Bids", "", "| Bid | Ticket | Member | Discount | Verdict | Source |", "|---|---|---|---:|---|---|");
  for (const b of r.bids) L.push(`| ${b.bid_no} | ${b.ticket_no} | ${b.member_name ?? "-"} | ${b.discount === null ? "-" : inr(b.discount)} | ${VERDICT[b.verdict]}${b.reason ? `: ${b.reason}` : ""} | ${b.source} |`);
  if (r.dues) {
    L.push("", "## Dues this month", "", "| Ticket | Member | Instalment | Share of discount | Due | Arrears | Source |", "|---|---|---:|---:|---:|---:|---|");
    for (const d of r.dues) L.push(`| ${d.ticket_no} | ${d.member_name} | ${inr(d.instalment)} | ${inr(d.share_of_discount)} | ${inr(d.due_this_month)} | ${inr(d.arrears)} | ${d.source} |`);
  }
  if (r.warnings.length) L.push("", "## Warnings", "", ...r.warnings.map((w) => `- ${w}`));
  return L.join("\n") + "\n";
}

export function duesNotice(r, d) {
  return [
    `To: ${d.member_name} (ticket ${d.ticket_no})`,
    `Chit group ${r.group.group_id}, instalment ${r.group.auction_month} of ${r.group.duration_months}`,
    "",
    `Monthly subscription: ${inr(d.instalment)}`,
    `Less your share of discount: ${inr(d.share_of_discount)}`,
    `Amount due this month: ${inr(d.due_this_month)}`,
    d.arrears > 0 ? `Arrears outstanding: ${inr(d.arrears)}. Please clear them to remain eligible to bid.` : "",
    `Total payable: ${inr(d.total_payable)}`,
    "",
    `This month's auction was won by ticket ${r.winner.ticket_no} at a discount of ${inr(r.figures.discount)}.`,
    "This is a mock notice generated for a demonstration; no real message is sent.",
  ].filter((x) => x !== "").join("\n") + "\n";
}
