import * as http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve, relative, sep, isAbsolute, basename } from "node:path";
import { isEventDelta, mergeEventDelta } from "@truefoundry/trueforge-sdk";
import { ROOT, TRUEFORGE_URL } from "./env.mjs";
import { parseCsv, inr } from "./chit.mjs";
import { OUT } from "./mcp-server.mjs";

const PUBLIC = resolve(ROOT, "public");
const INPUT_DIRS = ["cases", "tests/cases"];
const FILES = ["group.csv", "members.csv", "bids.csv"];
const MAX_FILE = 512 * 1024;
const MAX_BODY = 2 * 1024 * 1024;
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

const rel = (abs) => relative(ROOT, abs).split(sep).join("/");

function inputFolders() {
  const found = [];
  for (const d of INPUT_DIRS) {
    const base = resolve(ROOT, d);
    if (!existsSync(base)) continue;
    const walk = (dir, depth) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (!statSync(p).isDirectory()) continue;
        if (FILES.every((f) => existsSync(join(p, f)))) found.push({ folder: rel(p), group: d === "cases" ? (rel(p).startsWith("cases/uploads/") ? "Uploaded" : "Samples") : "Test cases" });
        else if (depth < 1) walk(p, depth + 1);
      }
    };
    walk(base, 0);
  }
  return found;
}

function knownFolder(folder) {
  const f = String(folder ?? "");
  const hit = inputFolders().find((x) => x.folder === f);
  if (!hit) throw Object.assign(new Error("Unknown input folder."), { code: 400 });
  const abs = resolve(ROOT, hit.folder);
  const r = relative(ROOT, abs);
  if (r.startsWith("..") || isAbsolute(r)) throw Object.assign(new Error("Bad folder."), { code: 400 });
  return hit.folder;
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
    if (size > MAX_BODY) throw Object.assign(new Error("Request too large."), { code: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("Invalid JSON."), { code: 400 }); }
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

export async function startUiServer(port, { runAgent, instructionFor }) {
  const token = randomBytes(24).toString("hex");
  const okToken = (t) => { const a = Buffer.from(String(t ?? "")), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b); };
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let current = null;

  const emit = (run, ev) => {
    run.events.push(ev);
    for (const c of run.clients) c.write(`data: ${JSON.stringify(ev)}\n\n`);
  };

  async function startRun(folder) {
    if (current && !current.done) throw Object.assign(new Error("A settlement is already running."), { code: 409 });
    const id = randomBytes(6).toString("hex");
    const run = { id, folder, events: [], clients: new Set(), pending: new Map(), done: false, sessionId: null, started: Date.now() };
    current = run;
    const name = basename(folder);
    const reportOf = () => { try { return JSON.parse(readFileSync(join(OUT, name, "report.json"), "utf8")); } catch { return null; } };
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
    emit(run, { kind: "start", folder, instruction: instructionFor(folder) });
    runAgent({
      instruction: instructionFor(folder),
      onEvent(ev) {
        if (isEventDelta(ev)) { const base = evs.get(ev.id); if (base) mergeEventDelta(base, ev); } else evs.set(ev.id, ev);
        if (ev.type === "session") { run.sessionId = ev.sessionId; emit(run, { kind: "session", url: ev.url, model: ev.model }); }
        else if (ev.type === "retry") emit(run, { kind: "retry", attempt: ev.attempt, reason: String(ev.reason ?? "").slice(0, 200) });
        else if (ev.type === "fallback") emit(run, { kind: "fallback", from: ev.from, to: ev.to, reason: String(ev.reason ?? "").slice(0, 200) });
        else if (ev.type === "thread.created") emit(run, { kind: "thread", id: ev.threadId ?? ev.id });
        else if (ev.type === "tool.response") {
          const text = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content ?? "");
          emit(run, { kind: "step", name: toolName(ev.toolCallId), ok: !/^Error:/.test(text), thread: ev.threadId ?? "main" });
          if (reportOf()) emit(run, { kind: "report" });
        } else if (ev.type === "model.message.delta" && typeof ev.delta?.content === "string") emit(run, { kind: "text", delta: ev.delta.content });
      },
      decide(call) {
        if (call.kind !== "approval") return { content: "No answer is available." };
        return new Promise((resolveDecision) => {
          run.pending.set(call.id, resolveDecision);
          emit(run, { kind: "approval", callId: call.id, name: call.name, summary: summarizeArgs(call.name, call.args, reportOf()) });
        });
      },
    }).then((res) => {
      run.done = true;
      emit(run, { kind: "done", status: res.status, message: res.message ?? null, output: res.output ?? "", metrics: res.metrics ?? null, seconds: (Date.now() - run.started) / 1000, url: res.url, toolCalls: res.toolCalls });
    }).catch((e) => {
      run.done = true;
      emit(run, { kind: "done", status: "error", message: e.message, output: "", seconds: (Date.now() - run.started) / 1000 });
    });
    return run;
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
        if (file === "index.html") body = body.replace("__UI_TOKEN__", token).replace("__TRUEFORGE_URL__", TRUEFORGE_URL);
        return send(res, 200, body, TYPES[file.slice(file.lastIndexOf("."))]);
      }

      const authed = okToken(req.headers["x-ui-token"]) || (req.method === "GET" && url.pathname === "/api/events" && okToken(url.searchParams.get("token")));
      if (!authed) return send(res, 401, { error: "Missing or wrong UI token." });

      if (req.method === "GET" && url.pathname === "/api/inputs") return send(res, 200, inputFolders());

      if (req.method === "GET" && url.pathname === "/api/health") {
        let tf = false;
        try { tf = (await fetch(`${TRUEFORGE_URL}/api/v1/models`, { signal: AbortSignal.timeout(3000) })).ok; } catch {}
        return send(res, 200, { trueforge: tf, trueforgeUrl: TRUEFORGE_URL, running: !!(current && !current.done) });
      }

      if (req.method === "GET" && url.pathname === "/api/source") {
        const folder = knownFolder(url.searchParams.get("folder"));
        const file = url.searchParams.get("file");
        if (!FILES.includes(file)) return send(res, 400, { error: "Unknown file." });
        return send(res, 200, { file, rows: parseCsv(readFileSync(join(ROOT, folder, file), "utf8")).slice(0, 2001) });
      }

      if (req.method === "GET" && url.pathname === "/api/report") {
        const folder = knownFolder(url.searchParams.get("folder"));
        const p = join(OUT, basename(folder), "report.json");
        if (!existsSync(p)) return send(res, 404, { error: "No report yet." });
        const r = JSON.parse(readFileSync(p, "utf8"));
        const extra = {};
        for (const [f, k] of [["verification.json", "verification"], ["payout.json", "payout_tx"]]) { const q = join(OUT, basename(folder), f); if (existsSync(q)) extra[k] = JSON.parse(readFileSync(q, "utf8")); }
        extra.notices_sent = existsSync(join(OUT, basename(folder), "outbox"));
        return send(res, 200, { ...r, ...extra });
      }

      if (req.method === "GET" && url.pathname === "/api/events") {
        const run = current && current.id === url.searchParams.get("run") ? current : null;
        if (!run) return send(res, 404, { error: "No such run." });
        res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream", connection: "keep-alive" });
        for (const ev of run.events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        run.clients.add(res);
        const ping = setInterval(() => res.write(": ping\n\n"), 15000);
        req.on("close", () => { clearInterval(ping); run.clients.delete(res); });
        return;
      }

      if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "JSON only." });
      const body = await readBody(req);

      if (url.pathname === "/api/upload") {
        const files = body.files ?? {};
        for (const f of FILES) {
          if (typeof files[f] !== "string" || !files[f].trim()) return send(res, 400, { error: `${f} is required.` });
          if (Buffer.byteLength(files[f]) > MAX_FILE) return send(res, 413, { error: `${f} is larger than 512 KB.` });
          if (/\u0000/.test(files[f])) return send(res, 400, { error: `${f} is not a text file.` });
        }
        const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
        const label = String(body.label ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);
        const dir = join(ROOT, "cases", "uploads", `${stamp}${label ? "-" + label : ""}-${randomBytes(2).toString("hex")}`);
        mkdirSync(dir, { recursive: true });
        for (const f of FILES) writeFileSync(join(dir, f), files[f]);
        return send(res, 200, { folder: rel(dir) });
      }

      if (url.pathname === "/api/run") {
        const run = await startRun(knownFolder(body.folder));
        return send(res, 200, { run: run.id });
      }

      if (url.pathname === "/api/decide") {
        const run = current && current.id === body.run ? current : null;
        const fn = run?.pending.get(String(body.callId));
        if (!fn) return send(res, 404, { error: "No pending approval with that id." });
        run.pending.delete(String(body.callId));
        const allow = body.allow === true;
        fn(allow ? { allow: true } : { allow: false, reason: "Denied by the foreman in the settlement desk." });
        emit(run, { kind: "decided", callId: String(body.callId), allow });
        return send(res, 200, { ok: true });
      }

      if (url.pathname === "/api/cancel") {
        if (!current || current.done || !current.sessionId) return send(res, 409, { error: "Nothing is running." });
        for (const [id, fn] of current.pending) { fn({ allow: false, reason: "Run stopped by the foreman." }); current.pending.delete(id); }
        try { await fetch(`${TRUEFORGE_URL}/api/v1/sessions/${current.sessionId}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); } catch {}
        emit(current, { kind: "cancelled" });
        return send(res, 200, { ok: true });
      }

      return send(res, 404, { error: "Not found." });
    } catch (e) {
      return send(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.code ? e.message : "Internal error." });
    }
  });
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(port, "127.0.0.1", ok); });
  return { server, url: `http://127.0.0.1:${port}` };
}
