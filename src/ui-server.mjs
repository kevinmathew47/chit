import * as http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, relative, sep, basename } from "node:path";
import { isEventDelta, mergeEventDelta } from "@truefoundry/trueforge-sdk";
import { ROOT, TRUEFORGE_URL, modelConfig } from "./env.mjs";
import { parseCsv, inr, classifyCsv } from "./chit.mjs";
import { OUT, auditLog } from "./mcp-server.mjs";
import { createConversation, availableModels, messageWithInput } from "./agent-client.mjs";

const PUBLIC = resolve(ROOT, "public");
const FILES = ["group.csv", "members.csv", "bids.csv"];
const MAX_FILE = 512 * 1024;
const MAX_FILES = 6;
const MAX_TEXT = 2000;
const MAX_BODY = 4 * 1024 * 1024;
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
const HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
};
const SAMPLE_LABELS = { sample_1_normal: "Normal month", sample_2_hard: "Hard month", sample_3_bad_input: "Bad input" };

const rel = (abs) => relative(ROOT, abs).split(sep).join("/");
const fail = (code, msg) => Object.assign(new Error(msg), { code });

function inputFolders() {
  const found = [];
  const add = (base, group, depth = 0) => {
    if (!existsSync(base)) return;
    for (const name of readdirSync(base)) {
      const p = join(base, name);
      if (!statSync(p).isDirectory()) continue;
      if (FILES.every((f) => existsSync(join(p, f)))) found.push({ folder: rel(p), group });
      else if (depth < 1) add(p, name === "uploads" ? "Uploaded" : group, depth + 1);
    }
  };
  add(resolve(ROOT, "cases"), "Samples");
  add(resolve(ROOT, "tests/cases"), "Test cases");
  return found;
}

const SAMPLE_NOTES = { sample_1_normal: "A plain month: highest valid discount wins, payout on security", sample_2_hard: "Rejected bids, a defaulter, a fake instruction in a remark, payout after deducting future instalments", sample_3_bad_input: "Broken input: the agent must stop and pay nothing" };
function categoryOf(type, status) {
  if (status === "BLOCKED") return "Stops safely";
  if (status === "NEEDS_DECISION") return "Needs the foreman";
  if (/^hold_/.test(type)) return "Payout held";
  if (/cap|commission|bidder|unknown_ticket|duplicate_bids|poisoned/.test(type)) return "Rejected bids and warnings";
  return "Settles normally";
}
function sampleLibrary() {
  const all = inputFolders();
  const out = all.filter((x) => x.group === "Samples").map((x) => ({ folder: x.folder, label: SAMPLE_LABELS[basename(x.folder)] ?? basename(x.folder), category: "Samples", note: SAMPLE_NOTES[basename(x.folder)] ?? "", expect: "" }));
  const seen = new Set();
  for (const x of all.filter((y) => y.group === "Test cases").sort((a, b) => a.folder.localeCompare(b.folder))) {
    const type = basename(x.folder).replace(/_\d+$/, "");
    if (seen.has(type)) continue;
    seen.add(type);
    let exp = {};
    try { exp = JSON.parse(readFileSync(join(ROOT, x.folder, "expected.json"), "utf8")); } catch {}
    const label = type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    out.push({ folder: x.folder, label, category: categoryOf(type, exp.status), note: String(exp.note ?? ""), expect: String(exp.status ?? "") });
  }
  return out;
}

function auditFor(run) {
  const path = join(OUT, "audit.jsonl");
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { const e = JSON.parse(line); if (e.run_id === run || (e.folder && basename(e.folder) === run)) out.push({ at: e.at, actor: e.actor, tool: e.tool, ok: e.ok, note: e.note }); } catch {}
  }
  return out.slice(-40);
}

function knownFolder(folder) {
  const hit = inputFolders().find((x) => x.folder === String(folder ?? ""));
  if (!hit) throw fail(400, "Unknown input folder.");
  return hit.folder;
}

function saveUpload(files) {
  if (!Array.isArray(files) || !files.length) throw fail(400, "No files attached.");
  if (files.length > MAX_FILES) throw fail(400, `Attach at most ${MAX_FILES} files.`);
  const roles = {};
  const unknown = [];
  for (const f of files) {
    const name = String(f?.name ?? "file").slice(0, 120);
    const text = f?.text;
    if (typeof text !== "string" || !text.trim()) throw fail(400, `${name} is empty.`);
    if (Buffer.byteLength(text) > MAX_FILE) throw fail(413, `${name} is larger than 512 KB.`);
    if (/\u0000/.test(text)) throw fail(400, `${name} is not a text file. Save it as CSV first.`);
    const role = classifyCsv(text);
    if (!role) { unknown.push(name); continue; }
    if (roles[role]) throw fail(400, `${roles[role].name} and ${name} both look like ${role}. Attach one of each.`);
    roles[role] = { name, text };
  }
  const missing = FILES.filter((r) => !roles[r]);
  if (missing.length) {
    const what = { "group.csv": "the group settings (key,value rows such as tickets, instalment, auction_month)", "members.csv": "the member register (ticket, name, status, arrears)", "bids.csv": "the bids (ticket, discount)" };
    throw fail(400, `Could not find ${missing.map((m) => what[m]).join(" and ")}${unknown.length ? `. Not recognised: ${unknown.join(", ")}` : ""}.`);
  }
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const dir = join(ROOT, "cases", "uploads", `${stamp}-${randomBytes(3).toString("hex")}`);
  mkdirSync(dir, { recursive: true });
  for (const r of FILES) writeFileSync(join(dir, r), roles[r].text);
  return { folder: rel(dir), mapping: Object.fromEntries(FILES.map((r) => [roles[r].name, r])) };
}

const send = (res, code, body, type = "application/json; charset=utf-8") => {
  res.writeHead(code, { ...HEADERS, "content-type": type });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw fail(413, "Request too large.");
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw fail(400, "Invalid JSON."); }
}

function unwrapArgs(args) {
  let a = args ?? {};
  if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = {}; } }
  if (a.arguments) {
    if (typeof a.arguments === "string") { try { a = JSON.parse(a.arguments); } catch { a = {}; } }
    else a = a.arguments;
  }
  return a;
}

function summarizeArgs(name, rawArgs, report) {
  const args = unwrapArgs(rawArgs);
  if (name === "release_payout") {
    if (!report?.winner || !report?.payout) return "Pay the computed prize through the mock bank (the tool refuses any other amount or ticket)";
    const asked = Math.round(Number(args.amount) * 100);
    const wrongAmount = Number.isFinite(asked) && asked !== report.payout.amount;
    const wrongTicket = args.ticket_no !== undefined && String(args.ticket_no) !== report.winner.ticket_no;
    const base = "Pay " + inr(report.payout.amount) + " to ticket " + report.winner.ticket_no + ", " + report.winner.member_name + ", through the mock bank";
    if (!wrongAmount && !wrongTicket) return base;
    return base + ". Warning: the agent asked for " + (Number.isFinite(asked) ? inr(asked) : "a different amount") + " to ticket " + (args.ticket_no ?? "?") + "; the tool will refuse anything but the computed payout";
  }
  if (name === "send_dues_notices") return "Send this month's dues notices to " + (report?.dues?.length ?? "all") + " members (mock outbox)";
  return name;
}

export async function startUiServer(port) {
  const token = randomBytes(24).toString("hex");
  const okToken = (t) => { const a = Buffer.from(String(t ?? "")), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b); };
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let chat = null;

  const newChat = (model) => ({ id: randomBytes(6).toString("hex"), conv: null, model: model || null, folder: null, busy: false, events: [], clients: new Set(), pending: new Map() });
  chat = newChat();

  const emit = (ev) => {
    chat.events.push(ev);
    if (chat.events.length > 3000) chat.events.splice(0, 1000);
    for (const c of chat.clients) {
      if (c.destroyed || c.writableEnded) { chat.clients.delete(c); continue; }
      c.write(`data: ${JSON.stringify(ev)}\n\n`);
    }
  };
  const reportOf = (folder) => { try { return JSON.parse(readFileSync(join(OUT, basename(folder), "report.json"), "utf8")); } catch { return null; } };

  async function ensureConversation() {
    if (chat.conv) return chat.conv;
    const evs = new Map();
    const toolName = (id) => {
      for (const e of evs.values()) {
        if (e.type !== "model.message") continue;
        const tc = (e.toolCalls ?? []).find((t) => t.id === id);
        if (!tc) continue;
        let n = tc.toolInfo?.name ?? tc.function?.name ?? "tool";
        if (n === "call_tool") { try { n = JSON.parse(tc.function?.arguments || "{}").tool_name ?? n; } catch {} }
        return n;
      }
      return "tool";
    };
    chat.conv = await createConversation({
      preferredModel: chat.model,
      onEvent(ev) {
        if (isEventDelta(ev)) { const base = evs.get(ev.id); if (base) mergeEventDelta(base, ev); } else evs.set(ev.id, ev);
        if (ev.type === "session") emit({ kind: "session", url: ev.url, model: ev.model });
        else if (ev.type === "retry") emit({ kind: "retry", attempt: ev.attempt, reason: String(ev.reason ?? "").slice(0, 200) });
        else if (ev.type === "fallback") emit({ kind: "fallback", from: ev.from, to: ev.to, reason: String(ev.reason ?? "").slice(0, 200) });
        else if (ev.type === "thread.created") emit({ kind: "thread" });
        else if (ev.type === "tool.response") {
          const text = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content ?? "");
          emit({ kind: "step", name: toolName(ev.toolCallId), ok: !/^Error:/.test(text), thread: ev.threadId ?? "main" });
          if (chat.folder && reportOf(chat.folder)) emit({ kind: "report", folder: chat.folder });
        } else if (ev.type === "model.message.delta" && typeof ev.delta?.content === "string" && (ev.threadId ?? "main") === "main") emit({ kind: "text", delta: ev.delta.content });
      },
      decide(call) {
        if (call.kind !== "approval") return { content: "No answer is available." };
        return new Promise((resolveDecision) => {
          const run = chat.folder ? basename(chat.folder) : null;
          chat.pending.set(call.id, (d) => { auditLog({ actor: "foreman", tool: call.name, run_id: run, ok: true, note: d.allow ? "approved" : `denied: ${d.reason ?? ""}` }); resolveDecision(d); });
          emit({ kind: "approval", callId: call.id, name: call.name, summary: summarizeArgs(call.name, call.args, chat.folder ? reportOf(chat.folder) : null) });
        });
      },
    });
    return chat.conv;
  }

  async function sendMessage(body) {
    if (chat.busy) throw fail(409, "The agent is still working on the last message.");
    const text = String(body.text ?? "").trim();
    if (text.length > MAX_TEXT) throw fail(400, `Messages are limited to ${MAX_TEXT} characters.`);
    let folder = null, mapping = null;
    if (Array.isArray(body.files) && body.files.length) ({ folder, mapping } = saveUpload(body.files));
    else if (body.sample) folder = knownFolder(body.sample);
    if (!folder && !chat.folder) throw fail(400, "Attach the auction files (group, members and bids) or choose a sample first.");
    if (!folder && !text) throw fail(400, "Type a message.");
    if (folder && chat.folder && folder !== chat.folder) { if (chat.conv) await chat.conv.cancel(); chat.conv = null; }
    if (folder) chat.folder = folder;
    const message = folder ? messageWithInput(text, folder) : text;
    chat.busy = true;
    emit({ kind: "user", text: text || "Settle this auction", folder, mapping });
    const conv = await ensureConversation().catch((e) => { chat.busy = false; throw fail(503, e.message); });
    conv.send(message).then((res) => {
      chat.busy = false;
      emit({ kind: "answer", status: res.status, message: res.message ?? null, output: res.output ?? "", metrics: res.metrics ?? null, seconds: res.seconds, model: res.model, url: res.url, folder: chat.folder });
    }).catch((e) => {
      chat.busy = false;
      emit({ kind: "answer", status: "error", message: e.message, output: "", seconds: 0 });
    });
    return { ok: true, folder: chat.folder, mapping };
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!allowedHosts.has(req.headers.host ?? "")) return send(res, 421, { error: "Wrong host." });
      const url = new URL(req.url, `http://${req.headers.host}`);
      const origin = req.headers.origin;
      if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ""))) return send(res, 403, { error: "Cross-origin request refused." });

      if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
        const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        if (!/^[a-z0-9-]+\.(html|css|js|svg)$/.test(file)) return send(res, 404, "Not found", "text/plain");
        const p = join(PUBLIC, file);
        if (!existsSync(p)) return send(res, 404, "Not found", "text/plain");
        let body = readFileSync(p, "utf8");
        if (file === "index.html") body = body.replace("__UI_TOKEN__", token);
        return send(res, 200, body, TYPES[file.slice(file.lastIndexOf("."))]);
      }

      const authed = okToken(req.headers["x-ui-token"]) || (req.method === "GET" && url.pathname === "/api/chat/events" && okToken(url.searchParams.get("token")));
      if (!authed) return send(res, 401, { error: "Missing or wrong UI token." });

      if (req.method === "GET" && url.pathname === "/api/health") {
        let tf = false;
        try { tf = (await fetch(`${TRUEFORGE_URL}/api/v1/models`, { signal: AbortSignal.timeout(3000) })).ok; } catch {}
        return send(res, 200, { trueforge: tf, busy: chat.busy, folder: chat.folder, model: chat.conv?.model ?? chat.model, session: chat.conv?.url ?? null });
      }

      if (req.method === "GET" && url.pathname === "/api/models") {
        let available = [];
        try { available = await availableModels(); } catch {}
        const order = (modelConfig().order ?? []).filter((m) => available.includes(m));
        return send(res, 200, { available: [...new Set([...order, ...available])], selected: chat.conv?.model ?? chat.model ?? order[0] ?? available[0] ?? null });
      }

      if (req.method === "GET" && url.pathname === "/api/samples") {
        return send(res, 200, sampleLibrary());
      }

      if (req.method === "GET" && url.pathname === "/api/source") {
        const folder = knownFolder(url.searchParams.get("folder"));
        const file = url.searchParams.get("file");
        if (!FILES.includes(file)) return send(res, 400, { error: "Unknown file." });
        return send(res, 200, { file, rows: parseCsv(readFileSync(join(ROOT, folder, file), "utf8")).slice(0, 2001) });
      }

      if (req.method === "GET" && url.pathname === "/api/report") {
        const folder = knownFolder(url.searchParams.get("folder"));
        const dir = join(OUT, basename(folder));
        const r = reportOf(folder);
        if (!r) return send(res, 404, { error: "No report yet." });
        const extra = { folder };
        for (const [f, k] of [["verification.json", "verification"], ["payout.json", "payout_tx"]]) { const q = join(dir, f); if (existsSync(q)) extra[k] = JSON.parse(readFileSync(q, "utf8")); }
        extra.notices_sent = existsSync(join(dir, "outbox"));
        const rc = join(dir, "report-check.json");
        if (existsSync(rc)) extra.report_check = JSON.parse(readFileSync(rc, "utf8"));
        extra.audit = auditFor(basename(folder));
        return send(res, 200, { ...r, ...extra });
      }

      if (req.method === "GET" && url.pathname === "/api/chat/events") {
        res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream", connection: "keep-alive" });
        res.write(`data: ${JSON.stringify({ kind: "hello", chat: chat.id, busy: chat.busy, folder: chat.folder })}\n\n`);
        for (const ev of chat.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        const current = chat;
        current.clients.add(res);
        const ping = setInterval(() => res.write(": ping\n\n"), 15000);
        req.on("close", () => { clearInterval(ping); current.clients.delete(res); });
        return;
      }

      if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "JSON only." });
      const body = await readBody(req);

      if (url.pathname === "/api/chat/send") return send(res, 200, await sendMessage(body));

      if (url.pathname === "/api/chat/decide") {
        const fn = chat.pending.get(String(body.callId));
        if (!fn) return send(res, 404, { error: "No pending approval with that id." });
        chat.pending.delete(String(body.callId));
        const allow = body.allow === true;
        fn(allow ? { allow: true } : { allow: false, reason: "Denied by the foreman in the Settlement Desk." });
        emit({ kind: "decided", callId: String(body.callId), allow });
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/chat/stop") {
        if (!chat.busy) return send(res, 409, { error: "Nothing is running." });
        for (const [id, fn] of chat.pending) { fn({ allow: false, reason: "Stopped by the foreman." }); chat.pending.delete(id); }
        await chat.conv?.cancel();
        emit({ kind: "stopped" });
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/chat/new") {
        if (chat.busy) await chat.conv?.cancel();
        for (const [, fn] of chat.pending) fn({ allow: false, reason: "Conversation reset." });
        const model = typeof body.model === "string" ? body.model.slice(0, 120) : null;
        if (model) {
          let available = [];
          try { available = await availableModels(); } catch {}
          if (!available.includes(model)) return send(res, 400, { error: "That model is not configured in TrueForge." });
        }
        const old = chat;
        chat = newChat(model);
        for (const c of old.clients) { c.write(`data: ${JSON.stringify({ kind: "reset", chat: chat.id })}\n\n`); chat.clients.add(c); }
        old.clients.clear();
        return send(res, 200, { ok: true, chat: chat.id, model: chat.model });
      }

      return send(res, 404, { error: "Not found." });
    } catch (e) {
      return send(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.code ? e.message : "Internal error." });
    }
  });
  await new Promise((ok, failListen) => { server.once("error", failListen); server.listen(port, "127.0.0.1", ok); });
  return { server, url: `http://127.0.0.1:${port}` };
}
