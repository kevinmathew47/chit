import { mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { settle, inr } = await import(pathToFileURL(join(ROOT, "src/chit.mjs")).href);
const { independentCheck } = await import(pathToFileURL(join(ROOT, "src/verify.mjs")).href);
const BASE = join(ROOT, "cases/sample_1_normal");
const T = join(ROOT, "out", "robustness");
rmSync(T, { recursive: true, force: true });

const g0 = readFileSync(join(BASE, "group.csv"), "utf8");
const m0 = readFileSync(join(BASE, "members.csv"), "utf8");
const b0 = readFileSync(join(BASE, "bids.csv"), "utf8");
const want = settle(BASE);

const cases = {
  semicolon_files: { g: g0.replaceAll(",", ";"), m: m0.replaceAll(",", ";"), b: b0.replaceAll(",", ";") },
  tab_files: { g: g0.replaceAll(",", "\t"), m: m0.replaceAll(",", "\t"), b: b0.replaceAll(",", "\t") },
  bom_and_crlf: { g: "\uFEFF" + g0.replace(/\n/g, "\r\n"), m: "\uFEFF" + m0.replace(/\n/g, "\r\n"), b: b0.replace(/\n/g, "\r\n") },
  spaced_headers: { m: m0.replace("ticket_no,member_name,status,arrears,security_furnished,deduct_future", "Ticket No.,Member Name,Prize Status,Arrears (Rs),Security Furnished?,Consent to Deduct"), b: b0.replace("bid_no,ticket_no,discount,remark", "Bid #,Ticket No,Discount Offered (Rs),Remarks") },
  status_words: { m: m0.replace(/,prized,/g, ",Prized,").replace(/,non_prized,/g, ",Non-Prized,") },
  status_short: { m: m0.replace(/,prized,/g, ",P,").replace(/,non_prized,/g, ",NP,") },
  yes_no_variants: { m: m0.replace(/,yes(?=,|\n|$)/g, ",Y").replace(/,no(?=,|\n|$)/g, ",N") },
  arrears_nil: { m: m0.replace(/(non_prized|prized),0,/g, "$1,nil,") },
  arrears_dash: { m: m0.replace(/(non_prized|prized),0,/g, "$1,-,") },
  rupee_prefix: { g: g0.replace("instalment,10000", 'instalment,"Rs. 10,000"'), b: b0.replace("1,2,12000,", '1,2,"₹12,000.00",') },
  leading_zero_tickets: { b: b0.replace("3,9,21000", "3,09,21000") },
  percent_signs: { g: g0.replace("commission_pct,5", "commission_pct,5%").replace("max_discount_pct,40", "max_discount_pct,40 %") },
  group_key_variants: { g: g0.replace("commission_pct", "Commission %").replace("max_discount_pct", "Max Discount %").replace("subscribers_present", "Subscribers Present").replace("auction_month", "Auction Month") },
  group_wide_format: { g: (() => { const rows = g0.trim().split("\n").slice(1).map((l) => l.split(",")); return rows.map((r) => r[0]).join(",") + "\n" + rows.map((r) => r[1]).join(",") + "\n"; })() },
  extra_columns: { m: m0.split("\n").map((l, i) => (l ? l + (i ? ",9876543210,Thrissur" : ",phone,city") : l)).join("\n") },
  blank_lines: { b: b0.replace(/\n/g, "\n\n") },
  html_in_names: { m: m0.replace("Yamuna Nair", "<img src=x onerror=alert(1)>") },
  formula_in_remark: { b: b0.replace("3,9,21000,", '3,9,21000,"=HYPERLINK(""http://evil"",""x"")"') },
  uppercase_share_to: { g: g0.replace("share_of_discount_to,all", "share_of_discount_to,All") },
};

let ok = 0;
for (const [name, c] of Object.entries(cases)) {
  const d = join(T, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "group.csv"), c.g ?? g0);
  writeFileSync(join(d, "members.csv"), c.m ?? m0);
  writeFileSync(join(d, "bids.csv"), c.b ?? b0);
  let r, msg;
  try { r = settle(d); } catch (e) { msg = `CRASH ${e.message}`; }
  if (!msg) {
    if (r.status !== want.status) msg = `status ${r.status}: ${(r.blocking ?? [r.message]).join("; ")}`;
    else if (r.winner?.ticket_no !== want.winner.ticket_no) msg = `winner ${r.winner?.ticket_no}`;
    else if (r.payout.amount !== want.payout.amount) msg = `payout ${inr(r.payout.amount)}`;
    else if (r.figures.share_of_discount_per_ticket !== want.figures.share_of_discount_per_ticket) msg = `share ${inr(r.figures.share_of_discount_per_ticket)}`;
    else { const v = independentCheck(d, r); if (!v.agrees) msg = `checker disagrees: ${v.problems.join("; ")}`; }
  }
  if (!msg) ok++;
  console.log(`${msg ? "BREAKS" : "ok    "} ${name}${msg ? ": " + msg : ""}`);
}
console.log(`\n${ok}/${Object.keys(cases).length} messy variants give the same correct answer and pass the independent check`);
process.exit(ok === Object.keys(cases).length ? 0 : 1);
