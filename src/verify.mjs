import { readFileSync } from "node:fs";
import { join } from "node:path";

function rows(path) {
  const lines = readFileSync(path, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const split = (l) => {
    const out = [];
    let cur = "", quoted = false;
    for (const ch of l) {
      if (ch === '"') quoted = !quoted;
      else if (ch === "," && !quoted) { out.push(cur.trim()); cur = ""; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  return lines.map(split);
}

const paise = (s) => {
  const t = String(s ?? "").replace(/[₹,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  return Math.round(Number(t) * 100);
};

export function independentCheck(dir, result) {
  const problems = [];
  const g = Object.fromEntries(rows(join(dir, "group.csv")).slice(1).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const N = Number(g.tickets), I = paise(g.instalment), dur = Number(g.duration_months), month = Number(g.auction_month);
  const G = N * I;
  const cap = Math.floor((G * Math.min(Number(g.max_discount_pct), 40)) / 100);
  const C = Math.round((G * Number(g.commission_pct)) / 100);
  const [mh, ...mr] = rows(join(dir, "members.csv"));
  const mi = (n) => mh.findIndex((h) => h.trim().toLowerCase() === n);
  const members = new Map(mr.map((r) => [r[mi("ticket_no")], { status: r[mi("status")].toLowerCase(), arrears: paise(r[mi("arrears")] || "0"), security: /^y/i.test(r[mi("security_furnished")] ?? ""), deduct: /^y/i.test(r[mi("deduct_future")] ?? "") }]));
  const [bh, ...br] = rows(join(dir, "bids.csv"));
  const bi = (n) => bh.findIndex((h) => h.trim().toLowerCase() === n);
  const ok = [];
  for (const r of br) {
    const t = r[bi("ticket_no")], d = paise(r[bi("discount")]), m = members.get(t);
    if (!(d > 0) || !m || m.status === "prized" || m.arrears > 0 || d > cap || d < C) continue;
    ok.push({ t, d });
  }
  const best = new Map();
  for (const b of ok) if (!best.has(b.t) || b.d > best.get(b.t)) best.set(b.t, b.d);
  const top = Math.max(...best.values());
  const leaders = [...best.entries()].filter(([, d]) => d === top).map(([t]) => t);
  const winner = leaders.length === 1 ? leaders[0] : (leaders.includes((g.lot_winner_ticket ?? "").trim()) ? g.lot_winner_ticket.trim() : null);
  const check = (label, mine, theirs) => { if (mine !== theirs) problems.push(`${label}: checker computed ${mine}, settlement says ${theirs}`); };
  check("gross chit amount", G, result.figures.gross_chit_amount);
  check("commission", C, result.figures.commission);
  check("winner ticket", winner, result.winner.ticket_no);
  check("discount", top, result.figures.discount);
  const net = G - top;
  check("net chit amount", net, result.figures.net_chit_amount);
  const recipients = (g.share_of_discount_to ?? "all").toLowerCase().startsWith("non") ? [...members.values()].filter((m) => m.status === "non_prized").length : members.size;
  const share = Math.floor((top - C) / recipients);
  check("share of discount per ticket", share, result.figures.share_of_discount_per_ticket);
  const w = members.get(winner);
  const future = (dur - month) * I;
  const pay = !w ? 0 : w.security ? net : w.deduct && net - future > 0 ? net - future : 0;
  check("payout amount", pay, result.payout.amount);
  return { agrees: problems.length === 0, problems, recomputed: { gross: G, commission: C, winner, discount: top, net, share, payout: pay } };
}
