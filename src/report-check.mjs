import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseCsv, toPaise, inr } from "./chit.mjs";

const FILES = ["group.csv", "members.csv", "bids.csv"];

function knownPaise(result) {
  const set = new Set([0]);
  const walk = (v) => {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) set.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
    else if (typeof v === "string") for (const m of v.matchAll(/₹\s?([\d,]+(?:\.\d{1,2})?)/g)) { const p = toPaise(m[1]); if (p !== null) set.add(p); }
  };
  walk(result);
  if (result.dues) for (const k of ["instalment", "share_of_discount", "due_this_month", "arrears", "total_payable"]) set.add(result.dues.reduce((a, d) => a + (d[k] ?? 0), 0));
  return set;
}

function rowCounts(dir) {
  const counts = {};
  for (const f of FILES) counts[f] = existsSync(join(dir, f)) ? parseCsv(readFileSync(join(dir, f), "utf8")).length : 0;
  return counts;
}

export function checkReport(dir, result, draft) {
  const text = String(draft ?? "");
  const issues = [];
  const known = knownPaise(result);
  const amounts = [...text.matchAll(/₹\s?([\d,]+(?:\.\d{1,2})?)/g)].map((m) => ({ raw: m[0], paise: toPaise(m[1]) }));
  for (const a of amounts) if (a.paise === null || !known.has(a.paise)) issues.push(`${a.raw.trim()} does not come from any tool result`);

  const counts = rowCounts(dir);
  const cites = [...text.matchAll(/\b([a-z_]+\.csv)\s+row\s+(\d+)/gi)].map((m) => ({ file: m[1].toLowerCase(), row: Number(m[2]) }));
  for (const c of cites) {
    if (!(c.file in counts)) issues.push(`cites ${c.file}, which is not one of this auction's files`);
    else if (c.row < 2 || c.row > counts[c.file]) issues.push(`cites ${c.file} row ${c.row}, which does not exist (data rows are 2 to ${counts[c.file]})`);
  }
  const cited = (source) => cites.some((c) => `${c.file} row ${c.row}` === String(source).toLowerCase());

  if (result.status === "SETTLED") {
    if (!text.includes(result.winner.member_name)) issues.push(`the winner ${result.winner.member_name} (ticket ${result.winner.ticket_no}) is not named`);
    if (!amounts.some((a) => a.paise === result.figures.net_chit_amount)) issues.push(`the net chit amount ${inr(result.figures.net_chit_amount)} is missing`);
    if (!cited(result.winner.source)) issues.push(`the winning bid's source (${result.winner.source}) is not cited`);
    for (const b of result.bids.filter((x) => !["VALID", "SUPERSEDED"].includes(x.verdict))) if (!cited(b.source)) issues.push(`the rejected bid at ${b.source} (${b.verdict}) is not listed with its row`);
    if (result.payout.status === "HOLD" && !/\bh(e|o)ld\b/i.test(text)) issues.push("the payout is on hold but the draft does not say so");
  }
  if (result.status === "NEEDS_DECISION" && result.tied) for (const t of result.tied) if (!cited(t.source)) issues.push(`the tied bid at ${t.source} is not cited`);

  return { verdict: issues.length ? "FAIL" : "PASS", amounts_checked: amounts.length, citations_checked: cites.length, issues };
}
