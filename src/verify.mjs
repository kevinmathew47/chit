import { readNormalized } from "./chit.mjs";

export function independentCheck(dir, result) {
  const x = readNormalized(dir);
  const problems = [];
  const G = x.tickets * x.instalment;
  const cap = Math.floor((G * Math.min(x.maxDiscountPct, 40)) / 100);
  const C = Math.round((G * x.commissionPct) / 100);
  const members = new Map(x.members.map((m) => [m.ticket, m]));
  const best = new Map();
  for (const b of x.bids) {
    const m = members.get(b.ticket);
    const eligible = b.discount > 0 && m && m.status === "non_prized" && m.arrears === 0 && b.discount <= cap && b.discount >= C;
    if (eligible && (!best.has(b.ticket) || b.discount > best.get(b.ticket))) best.set(b.ticket, b.discount);
  }
  const top = best.size ? Math.max(...best.values()) : 0;
  const leaders = [...best.entries()].filter(([, d]) => d === top).map(([t]) => t);
  const winner = leaders.length === 1 ? leaders[0] : leaders.includes(x.lotWinner) ? x.lotWinner : null;
  const net = G - top;
  const recipients = x.shareTo.startsWith("non") ? x.members.filter((m) => m.status === "non_prized").length : x.members.length;
  const share = Math.floor((top - C) / recipients);
  const w = members.get(winner);
  const future = (x.duration - x.month) * x.instalment;
  const pay = !w ? 0 : w.security ? net : w.deduct && net - future > 0 ? net - future : 0;
  const mine = { gross: G, commission: C, winner, discount: top, net, share, payout: pay };
  const theirs = { gross: result.figures.gross_chit_amount, commission: result.figures.commission, winner: result.winner.ticket_no, discount: result.figures.discount, net: result.figures.net_chit_amount, share: result.figures.share_of_discount_per_ticket, payout: result.payout.amount };
  for (const k of Object.keys(mine)) if (mine[k] !== theirs[k]) problems.push(`${k}: checker computed ${mine[k]}, settlement says ${theirs[k]}`);
  return { agrees: problems.length === 0, problems, recomputed: mine };
}
