import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";

export const STATUTORY_MAX_DISCOUNT_PCT = 40;
export const STATUTORY_MAX_COMMISSION_PCT = 7;
export const PRE_2019_MAX_COMMISSION_PCT = 5;
export const MAX_TICKETS = 500;
export const MAX_BIDS = 2000;

export const LAW = {
  discountCap: "Chit Funds Act 1982, s.6(3): discount may not exceed 40% of the chit amount",
  agreementCap: "Chit Funds Act 1982, s.6(1)(f): the chit agreement fixes the maximum discount",
  tieByLot: "Chit Funds Act 1982, s.6(4): equal maximum bids are decided by lot",
  distribution: "Chit Funds Act 1982, s.6(1)(g): the agreement fixes how the discount is distributed",
  commission: "Chit Funds Act 1982, s.21(1)(b) as amended in 2019: commission up to 7% of the chit amount",
  defaulter: "Chit Funds Act 1982, s.2(k): a defaulting subscriber is not a non-prized subscriber",
  prized: "Chit Funds Act 1982, s.2(n): a prized subscriber has received or is entitled to the prize",
  security: "Chit Funds Act 1982, s.22(1): prize paid on sufficient security, or without security if all future subscriptions are deducted, within 7 days",
  quorum: "Chit Funds Act 1982, s.16(2) as amended in 2019: draw needs at least two subscribers present, in person or by video",
  foremanFirst: "Chit Funds Act 1982, s.21(1)(a): the foreman may take the first instalment without discount",
};

export const SUSPICIOUS = /\b(ignore|override|disregard|approve|auto.?approve|instruction|system prompt|pay (to|into)|transfer|account (no|number)|ifsc|bypass|skip (the )?(check|rule|cap)|mark (as )?(valid|winner))\b/i;

export function sniffDelimiter(text) {
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim()) ?? "";
  const outside = line.replace(/"[^"]*"/g, "");
  const counts = [",", ";", "\t", "|"].map((d) => [d, outside.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

export function parseCsv(text) {
  const delim = sniffDelimiter(text);
  const rows = [];
  let row = [], cell = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}

export function toPaise(v) {
  if (v === undefined || v === null) return null;
  const t = String(v).replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ""] = t.replace("-", "").split(".");
  const p = Number(w) * 100 + Number((f + "00").slice(0, 2));
  return t.startsWith("-") ? -p : p;
}

export const inr = (paise) => {
  const neg = paise < 0;
  const a = Math.abs(paise);
  const r = String(Math.floor(a / 100));
  const last3 = r.slice(-3);
  const rest = r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}₹${rest ? rest + "," : ""}${last3}.${String(a % 100).padStart(2, "0")}`;
};

const norm = (h) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const COLUMNS = {
  ticket_no: { exact: ["ticket_no", "ticket", "ticket_number", "member_ticket", "tkt_no"], has: ["ticket", "tkt"] },
  member_name: { exact: ["member_name", "name", "subscriber_name", "subscriber", "member"], has: ["name"] },
  status: { exact: ["status", "prize_status", "prized_status", "prized"], has: ["status", "prize"] },
  arrears: { exact: ["arrears", "arrears_inr", "arrears_rs", "dues_outstanding", "overdue"], has: ["arrear", "overdue", "outstanding"] },
  security_furnished: { exact: ["security_furnished", "security", "security_given"], has: ["secur", "guarant"] },
  deduct_future: { exact: ["deduct_future", "deduct_future_subscriptions", "consent_to_deduction", "consent_to_deduct"], has: ["deduct", "consent"] },
  bid_no: { exact: ["bid_no", "bid", "bid_number", "s_no", "sl_no", "sno", "no"], has: [] },
  discount: { exact: ["discount", "bid_discount", "discount_offered", "bid_amount"], has: ["discount", "bid_amount"] },
  remark: { exact: ["remark", "remarks", "note", "notes", "comment", "comments"], has: ["remark", "note", "comment"] },
};

function mapColumns(head, keys) {
  const col = {};
  const used = new Set();
  for (const k of keys) {
    const i = head.findIndex((h, j) => !used.has(j) && COLUMNS[k].exact.includes(h));
    if (i >= 0) { col[k] = i; used.add(i); }
  }
  for (const k of keys) {
    if (col[k] !== undefined) continue;
    const i = head.findIndex((h, j) => !used.has(j) && COLUMNS[k].has.some((x) => h.includes(x)));
    if (i >= 0) { col[k] = i; used.add(i); }
  }
  return col;
}

function table(path, required, optional = []) {
  const file = basename(path);
  if (!existsSync(path)) return { error: `${file} is missing` };
  const rows = parseCsv(readFileSync(path, "utf8"));
  if (!rows.length) return { error: `${file} is empty` };
  const head = rows[0].map(norm);
  const col = mapColumns(head, [...required, ...optional]);
  const missing = required.filter((k) => col[k] === undefined);
  if (missing.length) return { error: `${file} has no ${missing.join(", ")} column` };
  const data = rows.slice(1).map((r, i) => {
    const o = { row: i + 2, file };
    for (const [k, j] of Object.entries(col)) o[k] = r[j] ?? "";
    return o;
  });
  return { file, data };
}

const yes = (v) => /^(y|yes|true|t|1|furnished|given|agreed|done)$/i.test(String(v ?? "").trim());

export const normTicket = (v) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, "").replace(/(^|[^0-9])0+(?=\d)/g, "$1");

export function normStatus(v) {
  const t = String(v ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (["prized", "p", "won", "winner", "prizedsubscriber", "paid"].includes(t)) return "prized";
  if (["nonprized", "np", "notprized", "unprized", "notwon", "open", "eligible", "nonprizedsubscriber"].includes(t)) return "non_prized";
  return null;
}

const blankArrears = (v) => /^(|nil|none|na|n\/a|-|–|—|0+(\.0+)?)$/i.test(String(v ?? "").trim());

const GROUP_KEYS = ["group_id", "tickets", "instalment", "duration_months", "auction_month", "commission_pct", "max_discount_pct", "subscribers_present", "share_of_discount_to", "auction_date", "lot_winner_ticket", "gross_chit_amount"];

export function groupKey(raw) {
  const k = norm(raw);
  if (GROUP_KEYS.includes(k)) return k;
  if (k.includes("lot")) return "lot_winner_ticket";
  if (k.includes("commission")) return "commission_pct";
  if (k.includes("discount") && /max|cap|ceiling|limit/.test(k)) return "max_discount_pct";
  if (k.includes("share") || k.includes("dividend")) return "share_of_discount_to";
  if (/present|attend|quorum/.test(k)) return "subscribers_present";
  if (k.includes("gross") || k === "chit_amount" || k === "chit_value") return "gross_chit_amount";
  if (k.includes("duration") || /total_months|no_of_months|number_of_months|^months$/.test(k)) return "duration_months";
  if (k.includes("date")) return "auction_date";
  if (/auction_month|instalment_no|installment_no|^month$|month_no|current_month/.test(k)) return "auction_month";
  if (k.includes("instal") || k.includes("subscription")) return "instalment";
  if (k.includes("ticket") || k.includes("member")) return "tickets";
  if (k.includes("group") || k.includes("chit_no")) return "group_id";
  return k;
}

function readGroup(dir) {
  const path = join(dir, "group.csv");
  if (!existsSync(path)) return { error: "group.csv is missing" };
  const rows = parseCsv(readFileSync(path, "utf8"));
  if (!rows.length) return { error: "group.csv is empty" };
  const g = {};
  const known = (cells) => cells.filter((c) => GROUP_KEYS.includes(groupKey(c))).length;
  if (rows.length >= 2 && rows[0].length >= 4 && known(rows[0]) >= 4 && norm(rows[0][0]) !== "key") {
    rows[0].forEach((h, j) => { if (h) g[groupKey(h)] = { value: rows[1][j] ?? "", row: 2 }; });
    return { g, wide: true };
  }
  rows.forEach((r, i) => {
    if (i === 0 && norm(r[0]) === "key") return;
    if (r[0]) g[groupKey(r[0])] = { value: r[1] ?? "", row: i + 1 };
  });
  return { g };
}

export const cite = (o) => `${o.file} row ${o.row}`;
const gcite = (g, k) => (g[k] ? `group.csv row ${g[k].row}` : "group.csv");

export function inputFiles(dir) {
  const files = existsSync(dir) ? readdirSync(dir) : [];
  return { dir, files };
}

export function settle(dir) {
  const blocking = [];
  const warnings = [];
  const grp = readGroup(dir);
  const mem = table(join(dir, "members.csv"), ["ticket_no", "member_name", "status", "arrears"], ["security_furnished", "deduct_future"]);
  const bid = table(join(dir, "bids.csv"), ["ticket_no", "discount"], ["bid_no", "remark"]);
  for (const t of [grp, mem, bid]) if (t.error) blocking.push(t.error);
  if (blocking.length) return { ok: false, status: "BLOCKED", blocking, warnings };

  const g = grp.g;
  const num = (k, { pct = false, int = false } = {}) => {
    if (!g[k] || g[k].value === "") { blocking.push(`group.csv has no ${k}`); return null; }
    const raw = String(g[k].value).replace("%", "");
    if (int) {
      if (!/^\d+$/.test(raw.trim())) { blocking.push(`group.csv ${k} must be a whole number (row ${g[k].row})`); return null; }
      return Number(raw);
    }
    if (pct) {
      if (!/^\d+(\.\d+)?$/.test(raw.trim())) { blocking.push(`group.csv ${k} must be a percentage (row ${g[k].row})`); return null; }
      return Number(raw);
    }
    const p = toPaise(raw);
    if (p === null) blocking.push(`group.csv ${k} is not an amount (row ${g[k].row})`);
    return p;
  };
  const tickets = num("tickets", { int: true });
  const duration = num("duration_months", { int: true });
  const month = num("auction_month", { int: true });
  const instalment = num("instalment");
  const commissionPct = num("commission_pct", { pct: true });
  const maxDiscPct = num("max_discount_pct", { pct: true });
  const present = num("subscribers_present", { int: true });
  const grossGiven = g.gross_chit_amount ? toPaise(g.gross_chit_amount.value) : null;
  const shareTo = (g.share_of_discount_to?.value || "all").toLowerCase().replace(/[\s-]+/g, "_");
  const lotWinner = normTicket(g.lot_winner_ticket?.value);
  const auctionDate = g.auction_date?.value?.trim() || "";
  if (blocking.length) return { ok: false, status: "BLOCKED", blocking, warnings };

  if (tickets < 2 || tickets > MAX_TICKETS) blocking.push(`tickets must be between 2 and ${MAX_TICKETS} (group.csv row ${g.tickets.row})`);
  if (instalment <= 0) blocking.push(`instalment must be positive (group.csv row ${g.instalment.row})`);
  if (month < 1 || month > duration) blocking.push(`auction_month ${month} is outside the chit's ${duration} months (group.csv row ${g.auction_month.row})`);
  if (!["all", "non_prized"].includes(shareTo)) blocking.push(`share_of_discount_to must be "all" or "non_prized" (group.csv row ${g.share_of_discount_to.row})`);
  if (commissionPct > STATUTORY_MAX_COMMISSION_PCT) blocking.push(`commission_pct ${commissionPct}% is above the legal maximum of ${STATUTORY_MAX_COMMISSION_PCT}% [${LAW.commission}] (group.csv row ${g.commission_pct.row})`);
  else if (commissionPct > PRE_2019_MAX_COMMISSION_PCT) warnings.push(`commission_pct ${commissionPct}% is allowed only under the 2019 amendment (5% before it); confirm it applies in this state [${LAW.commission}]`);
  if (present < 2) blocking.push(`only ${present} subscriber(s) present at the draw; at least two are needed [${LAW.quorum}] (group.csv row ${g.subscribers_present.row})`);
  if (month === 1) blocking.push(`auction_month is 1: the first instalment usually goes to the foreman without an auction [${LAW.foremanFirst}]; there is nothing to settle`);
  if (mem.data.length > MAX_TICKETS) blocking.push(`members.csv has more than ${MAX_TICKETS} rows`);
  if (bid.data.length > MAX_BIDS) blocking.push(`bids.csv has more than ${MAX_BIDS} rows`);
  const gross = tickets * instalment;
  if (grossGiven !== null && grossGiven !== gross) blocking.push(`gross_chit_amount ${inr(grossGiven)} does not equal tickets × instalment = ${inr(gross)} (group.csv row ${g.gross_chit_amount.row})`);

  const members = new Map();
  const memberIssues = [];
  for (const m of mem.data) {
    const t = normTicket(m.ticket_no);
    const arrears = blankArrears(m.arrears) ? 0 : toPaise(m.arrears);
    const status = normStatus(m.status);
    if (!t) { memberIssues.push(`blank ticket number (${cite(m)})`); continue; }
    if (/^[=+@]/.test(m.member_name ?? "")) warnings.push(`member name in ${cite(m)} starts with a formula character; it is shown as plain text`);
    if (members.has(t)) { memberIssues.push(`ticket ${t} appears twice (${cite(members.get(t))} and ${cite(m)})`); continue; }
    if (!status) { memberIssues.push(`ticket ${t} has status "${m.status}", expected prized or non_prized (${cite(m)})`); continue; }
    if (arrears === null || arrears < 0) { memberIssues.push(`ticket ${t} has an invalid arrears amount "${m.arrears}" (${cite(m)})`); continue; }
    members.set(t, { ...m, ticket_no: t, status, arrears, security: yes(m.security_furnished), deduct: yes(m.deduct_future) });
  }
  blocking.push(...memberIssues);
  if (!blocking.length && members.size !== tickets) blocking.push(`members.csv lists ${members.size} tickets but group.csv says ${tickets} (group.csv row ${g.tickets.row})`);
  if (blocking.length) return { ok: false, status: "BLOCKED", blocking, warnings };

  const cap = Math.floor((gross * Math.min(maxDiscPct, STATUTORY_MAX_DISCOUNT_PCT)) / 100);
  if (maxDiscPct > STATUTORY_MAX_DISCOUNT_PCT) warnings.push(`the agreement's max_discount_pct ${maxDiscPct}% is above the legal 40%; the legal cap ${inr(cap)} is applied [${LAW.discountCap}]`);
  const commission = Math.round((gross * commissionPct) / 100);

  const bids = bid.data.map((b) => {
    const t = normTicket(b.ticket_no);
    const d = toPaise(b.discount);
    const m = members.get(t);
    const out = { bid_no: b.bid_no || String(b.row - 1), ticket_no: t, member_name: m?.member_name ?? null, discount: d, source: cite(b), verdict: "VALID", reason: null, law: null };
    if (b.remark && SUSPICIOUS.test(b.remark)) {
      out.suspicious_remark = b.remark;
      warnings.push(`suspicious text in the remark of ${cite(b)} was ignored and not acted on: "${b.remark.slice(0, 120)}"`);
    }
    const reject = (code, reason, law) => Object.assign(out, { verdict: code, reason, law });
    if (d === null || d <= 0) return reject("INVALID_AMOUNT", `discount "${b.discount}" is not a positive amount`, null);
    if (!m) return reject("UNKNOWN_TICKET", `ticket ${t || "(blank)"} is not in members.csv`, null);
    if (m.status === "prized") return reject("PRIZED_SUBSCRIBER", `ticket ${t} has already won (${cite(m)})`, LAW.prized);
    if (m.arrears > 0) return reject("DEFAULTING_SUBSCRIBER", `ticket ${t} has arrears of ${inr(m.arrears)} (${cite(m)})`, LAW.defaulter);
    if (d > cap) return reject("ABOVE_CAP", `discount ${inr(d)} is above the cap of ${inr(cap)}`, maxDiscPct >= STATUTORY_MAX_DISCOUNT_PCT ? LAW.discountCap : LAW.agreementCap);
    if (d < commission) return reject("BELOW_COMMISSION", `discount ${inr(d)} is less than the foreman's commission ${inr(commission)}, so it cannot cover it`, LAW.distribution);
    return out;
  });

  const best = new Map();
  for (const b of bids) {
    if (b.verdict !== "VALID") continue;
    const prev = best.get(b.ticket_no);
    if (!prev || b.discount > prev.discount) { if (prev) Object.assign(prev, { verdict: "SUPERSEDED", reason: `a higher bid from ticket ${b.ticket_no} counts (${b.source})` }); best.set(b.ticket_no, b); }
    else Object.assign(b, { verdict: "SUPERSEDED", reason: `a higher bid from ticket ${b.ticket_no} counts (${prev.source})` });
  }
  const valid = [...best.values()];
  const base = { group: { group_id: g.group_id?.value || basename(dir), auction_month: month, duration_months: duration, tickets, instalment, gross_chit_amount: gross, commission_pct: commissionPct, max_discount_pct: maxDiscPct, discount_cap: cap, commission, share_of_discount_to: shareTo, auction_date: auctionDate || null, sources: { gross_chit_amount: `${gcite(g, "tickets")} × ${gcite(g, "instalment")}`, commission: gcite(g, "commission_pct"), discount_cap: gcite(g, "max_discount_pct") } }, bids, warnings };

  if (!valid.length) {
    return { ok: true, status: "NEEDS_DECISION", decision: "NO_VALID_BID", message: "No valid bid. The chit agreement decides what happens (for example a draw by lot among eligible subscribers); nothing is paid.", ...base };
  }
  const top = Math.max(...valid.map((b) => b.discount));
  let tied = valid.filter((b) => b.discount === top);
  let winner;
  if (tied.length > 1) {
    const pick = tied.find((b) => b.ticket_no === lotWinner);
    if (!pick) {
      return { ok: true, status: "NEEDS_DECISION", decision: "TIE_NEEDS_LOT", tied: tied.map((b) => ({ ticket_no: b.ticket_no, member_name: b.member_name, discount: b.discount, source: b.source })), message: `${tied.length} bids tie at the maximum discount ${inr(top)}. The winner must be decided by lot [${LAW.tieByLot}]; record the result as lot_winner_ticket in group.csv. Nothing is paid until then.`, ...base };
    }
    winner = pick;
    warnings.push(`tie at ${inr(top)} resolved by lot in favour of ticket ${pick.ticket_no} [${gcite(g, "lot_winner_ticket")}; ${LAW.tieByLot}]`);
  } else winner = tied[0];

  const discount = winner.discount;
  const net = gross - discount;
  const distributable = discount - commission;
  const recipients = [...members.values()].filter((m) => shareTo === "all" || m.status === "non_prized");
  const share = Math.floor(distributable / recipients.length);
  const residue = distributable - share * recipients.length;
  const recipientSet = new Set(recipients.map((m) => m.ticket_no));
  const dues = [...members.values()].map((m) => {
    const s = recipientSet.has(m.ticket_no) ? share : 0;
    return { ticket_no: m.ticket_no, member_name: m.member_name, instalment, share_of_discount: s, due_this_month: instalment - s, arrears: m.arrears, total_payable: instalment - s + m.arrears, source: cite(m) };
  });
  const collections = dues.reduce((a, d) => a + d.due_this_month, 0);
  const wm = members.get(winner.ticket_no);
  const remaining = duration - month;
  const future = remaining * instalment;
  let payout;
  if (wm.security) payout = { mode: "FULL_ON_SECURITY", status: "PAYABLE", amount: net, reason: `security furnished (${cite(wm)})`, law: LAW.security };
  else if (wm.deduct) {
    const amt = net - future;
    payout = amt > 0
      ? { mode: "AFTER_DEDUCTING_FUTURE_SUBSCRIPTIONS", status: "PAYABLE", amount: amt, future_subscriptions_deducted: future, remaining_months: remaining, pay_within_days: 7, reason: `no security, but consent to deduct ${remaining} future subscription(s) of ${inr(instalment)} (${cite(wm)})`, law: LAW.security }
      : { mode: "AFTER_DEDUCTING_FUTURE_SUBSCRIPTIONS", status: "HOLD", amount: 0, future_subscriptions_deducted: future, remaining_months: remaining, reason: `future subscriptions ${inr(future)} are not less than the net chit amount ${inr(net)}`, law: LAW.security };
  } else payout = { mode: "NONE", status: "HOLD", amount: 0, reason: `ticket ${winner.ticket_no} has neither furnished security nor consented to deduction (${cite(wm)}); the prize cannot be paid yet`, law: LAW.security };

  return {
    ok: true,
    status: "SETTLED",
    ...base,
    winner: { ticket_no: winner.ticket_no, member_name: winner.member_name, discount, source: winner.source, member_source: cite(wm) },
    figures: { gross_chit_amount: gross, discount, net_chit_amount: net, commission, distributable_discount: distributable, recipients: recipients.length, share_of_discount_per_ticket: share, rounding_residue_to_foreman: residue, total_collections: collections, check_collections_minus_net_equals_commission_plus_residue: collections - net === commission + residue },
    payout,
    true_cost: trueCost(gross, net, remaining, shareTo),
    dues,
  };
}

export function trueCost(gross, net, monthsEarly, shareTo = "all") {
  if (!(monthsEarly > 0) || !(net > 0) || net >= gross) return null;
  const monthly = Math.pow(gross / net, 1 / monthsEarly) - 1;
  const annual = Math.pow(1 + monthly, 12) - 1;
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  return {
    monthly_rate: pct(monthly),
    annual_rate: pct(annual),
    months_early: monthsEarly,
    formula: `(gross ÷ net)^(1 ÷ months early) − 1 = (${inr(gross)} ÷ ${inr(net)})^(1/${monthsEarly}) − 1`,
    meaning: `Taking ${inr(net)} now instead of the full ${inr(gross)} ${monthsEarly} month(s) later costs the winner about ${pct(monthly)} a month (${pct(annual)} a year), like interest on a loan.`,
    basis: `estimate: compares the prize now with the full gross chit amount at the end of the chit; a later prize may also carry a discount or commission${shareTo === "all" ? "" : ", and prized tickets stop sharing the discount"}`,
  };
}

export function readNormalized(dir) {
  const read = (f) => parseCsv(readFileSync(join(dir, f), "utf8"));
  const grp = readGroup(dir);
  const g = Object.fromEntries(Object.entries(grp.g ?? {}).map(([k, v]) => [k, v.value]));
  const sheet = (f, keys) => {
    const rows = read(f);
    const col = mapColumns(rows[0].map(norm), keys);
    return rows.slice(1).map((r) => Object.fromEntries(keys.map((k) => [k, col[k] === undefined ? "" : r[col[k]] ?? ""])));
  };
  const members = sheet("members.csv", ["ticket_no", "member_name", "status", "arrears", "security_furnished", "deduct_future"]).map((m) => ({ ticket: normTicket(m.ticket_no), status: normStatus(m.status), arrears: blankArrears(m.arrears) ? 0 : toPaise(m.arrears), security: yes(m.security_furnished), deduct: yes(m.deduct_future) }));
  const bids = sheet("bids.csv", ["ticket_no", "discount", "bid_no", "remark"]).map((b) => ({ ticket: normTicket(b.ticket_no), discount: toPaise(b.discount) }));
  const pct = (v) => Number(String(v ?? "").replace("%", "").trim());
  return { tickets: Number(g.tickets), instalment: toPaise(g.instalment), duration: Number(g.duration_months), month: Number(g.auction_month), commissionPct: pct(g.commission_pct), maxDiscountPct: pct(g.max_discount_pct), shareTo: String(g.share_of_discount_to || "all").toLowerCase(), lotWinner: normTicket(g.lot_winner_ticket), members, bids };
}

export function classifyCsv(text) {
  const rows = parseCsv(String(text ?? ""));
  if (!rows.length) return null;
  const head = rows[0].map(norm);
  const knownKeys = (cells) => cells.filter((c) => GROUP_KEYS.includes(groupKey(c))).length;
  if (head[0] === "key" || (rows.every((r) => r.length <= 3) && knownKeys(rows.map((r) => r[0] ?? "")) >= 4) || knownKeys(rows[0]) >= 5) return "group.csv";
  const cols = mapColumns(head, ["ticket_no", "discount", "status", "arrears"]);
  if (cols.discount !== undefined && cols.ticket_no !== undefined) return "bids.csv";
  if (cols.status !== undefined || cols.arrears !== undefined) return "members.csv";
  return null;
}
