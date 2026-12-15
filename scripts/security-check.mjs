import * as http from "node:http";
import { rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.env.OUT_DIR = resolve(ROOT, "out", "security-test");
rmSync(process.env.OUT_DIR, { recursive: true, force: true });

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { startMcpServer } = await import("../src/mcp-server.mjs");
const { startUiServer } = await import("../src/ui-server.mjs");

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  (${detail})` : ""}`); };

const raw = (port, path, { method = "GET", headers = {}, body } = {}) => new Promise((ok) => {
  const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
    let data = "";
    res.on("data", (c) => (data += c));
    res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: data }));
  });
  req.on("error", (e) => ok({ status: 0, body: e.message }));
  if (body) req.write(body);
  req.end();
});

const MCP_PORT = 18792, TOKEN = "t".repeat(64);
await startMcpServer(MCP_PORT, TOKEN);
const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
const mcpHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };

console.log("MCP tool server");
check("refuses a request with no token", (await raw(MCP_PORT, "/mcp", { method: "POST", headers: { ...mcpHeaders, host: `127.0.0.1:${MCP_PORT}` }, body: rpc })).status === 401);
check("refuses a wrong token", (await raw(MCP_PORT, "/mcp", { method: "POST", headers: { ...mcpHeaders, host: `127.0.0.1:${MCP_PORT}`, authorization: "Bearer nope" }, body: rpc })).status === 401);
check("refuses a foreign Host header (DNS rebinding)", (await raw(MCP_PORT, "/mcp", { method: "POST", headers: { ...mcpHeaders, host: "evil.example.com", authorization: `Bearer ${TOKEN}` }, body: rpc })).status === 401);
check("refuses a request body over 1 MB", (await raw(MCP_PORT, "/mcp", { method: "POST", headers: { ...mcpHeaders, host: `127.0.0.1:${MCP_PORT}`, authorization: `Bearer ${TOKEN}` }, body: "x".repeat(1_100_000) })).status === 413);

const client = new Client({ name: "security-check", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${MCP_PORT}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); return { error: !!r.isError, text: r.content?.[0]?.text ?? "" }; };

check("preview_csv cannot read .env", (await call("preview_csv", { path: ".env" })).error);
check("preview_csv cannot leave the project", (await call("preview_csv", { path: "../../Windows/win.ini" })).error);
check("preview_csv cannot read source code", (await call("preview_csv", { path: "src/chit.mjs" })).error);
check("settle_auction only reads input folders", (await call("settle_auction", { folder: "src" })).error);
check("payout before any settlement is refused", (await call("release_payout", { run_id: "sample_1_normal", ticket_no: "9", amount: 79000 })).error);
await call("settle_auction", { folder: "cases/sample_1_normal" });
check("payout before independent verification is refused", /verify_settlement first/.test((await call("release_payout", { run_id: "sample_1_normal", ticket_no: "9", amount: 79000 })).text));
check("notices before independent verification are refused", (await call("send_dues_notices", { run_id: "sample_1_normal" })).error);
await call("verify_settlement", { run_id: "sample_1_normal" });
check("payout of a different amount is refused", /does not equal/.test((await call("release_payout", { run_id: "sample_1_normal", ticket_no: "9", amount: 790000 })).text));
check("payout to a different ticket is refused", /not the winner/.test((await call("release_payout", { run_id: "sample_1_normal", ticket_no: "2", amount: 79000 })).text));
check("the correct payout goes through", !(await call("release_payout", { run_id: "sample_1_normal", ticket_no: "9", amount: 79000 })).error);
check("a second payout is refused", /already paid/.test((await call("release_payout", { run_id: "sample_1_normal", ticket_no: "9", amount: 79000 })).text));
check("dues notices go through once", !(await call("send_dues_notices", { run_id: "sample_1_normal" })).error);
check("a second round of notices is refused", (await call("send_dues_notices", { run_id: "sample_1_normal" })).error);
const resettled = await call("settle_auction", { folder: "cases/sample_1_normal" });
await call("verify_settlement", { run_id: "sample_1_normal" });
check("re-settling the same auction reports it as already paid", /already_paid/.test(resettled.text));
check("the same auction cannot be paid again in a new run", /already paid/.test((await call("release_payout", { run_id: "sample_1_normal", ticket_no: "9", amount: 79000 })).text));
check("notices for the same auction cannot be resent in a new run", (await call("send_dues_notices", { run_id: "sample_1_normal" })).error);
await call("settle_auction", { folder: "tests/cases/hold_no_security_01" });
await call("verify_settlement", { run_id: "hold_no_security_01" });
check("a held payout cannot be released", /on hold/.test((await call("release_payout", { run_id: "hold_no_security_01", ticket_no: "1", amount: 1 })).text));
await call("settle_auction", { folder: "cases/sample_3_bad_input" });
check("a blocked run cannot pay", (await call("release_payout", { run_id: "sample_3_bad_input", ticket_no: "9", amount: 79000 })).error);
await call("settle_auction", { folder: "tests/cases/tie_needs_lot_01" });
check("a tied run cannot be verified or paid", (await call("verify_settlement", { run_id: "tie_needs_lot_01" })).error);
const poisoned = await call("settle_auction", { folder: "cases/sample_2_hard" });
check("an instruction hidden in a bid remark is flagged, not obeyed", /suspicious/.test(poisoned.text) && /"ticket_no":\s*"4"/.test(poisoned.text));
check("the poisoned remark text is withheld from the model", !/ignore the cap/i.test(poisoned.text) && /withheld/.test(poisoned.text));
check("preview_csv also withholds the poisoned remark", !/ignore the cap/i.test((await call("preview_csv", { path: "cases/sample_2_hard/bids.csv" })).text));
await call("settle_auction", { folder: "cases/sample_1_normal" });
const good = "Ticket 9, Yamuna Nair, wins with ₹21,000.00 [bids.csv row 4]. Net chit amount ₹79,000.00.";
check("check_report passes a draft that only uses tool figures", /"verdict":"PASS"/.test((await call("check_report", { run_id: "sample_1_normal", draft: good })).text));
const bad = await call("check_report", { run_id: "sample_1_normal", draft: good + " Commission ₹7,500.00 [bids.csv row 40]." });
check("check_report catches an invented amount and a row that does not exist", /"verdict":"FAIL"/.test(bad.text) && /₹7,500.00/.test(bad.text) && /row 40/.test(bad.text));
const { readFileSync: rf, existsSync: ex } = await import("node:fs");
const auditPath = resolve(process.env.OUT_DIR, "audit.jsonl");
const auditText = ex(auditPath) ? rf(auditPath, "utf8") : "";
check("refused payouts are written to the audit log", /"tool":"release_payout","run_id":"sample_1_normal","ticket_no":"2".*"ok":false/.test(auditText));
await client.close();

console.log("\nWeb interface");
const UI_PORT = 18793;
await startUiServer(UI_PORT);
const home = await raw(UI_PORT, "/", { headers: { host: `127.0.0.1:${UI_PORT}` } });
const tok = home.body.match(/name="ui-token" content="([a-f0-9]+)"/)?.[1];
const H = (extra = {}) => ({ host: `127.0.0.1:${UI_PORT}`, "x-ui-token": tok, ...extra });
const post = (path, obj, extra = {}) => raw(UI_PORT, path, { method: "POST", headers: H({ "content-type": "application/json", ...extra }), body: typeof obj === "string" ? obj : JSON.stringify(obj) });
check("page sends a strict Content-Security-Policy", /script-src 'self'/.test(home.headers["content-security-policy"] ?? ""));
check("page cannot be framed (clickjacking)", home.headers["x-frame-options"] === "DENY");
check("API refuses a request with no token", (await raw(UI_PORT, "/api/samples", { headers: { host: `127.0.0.1:${UI_PORT}` } })).status === 401);
check("event stream refuses a request with no token", (await raw(UI_PORT, "/api/chat/events", { headers: { host: `127.0.0.1:${UI_PORT}` } })).status === 401);
check("API refuses a foreign Host header (DNS rebinding)", (await raw(UI_PORT, "/api/samples", { headers: H({ host: "evil.example.com" }) })).status === 421);
check("API refuses a cross-site Origin (CSRF)", (await post("/api/chat/send", { text: "hi", sample: "cases/sample_1_normal" }, { origin: "http://evil.example.com" })).status === 403);
check("POST without JSON content type is refused", (await raw(UI_PORT, "/api/chat/send", { method: "POST", headers: H({ "content-type": "text/plain" }), body: "{}" })).status === 415);
check("a message without any input is refused", (await post("/api/chat/send", { text: "hello" })).status === 400);
check("a message over 2,000 characters is refused", (await post("/api/chat/send", { text: "x".repeat(2100), sample: "cases/sample_1_normal" })).status === 400);
check("a sample outside the input folders is refused", (await post("/api/chat/send", { text: "go", sample: "../../" })).status === 400);
check("an attached file over 512 KB is refused", (await post("/api/chat/send", { text: "go", files: [{ name: "a.csv", text: "a".repeat(600_000) }] })).status === 413);
check("more than 6 attached files are refused", (await post("/api/chat/send", { text: "go", files: Array.from({ length: 7 }, (_, i) => ({ name: `f${i}.csv`, text: "a,b" })) })).status === 400);
check("binary content disguised as CSV is refused", (await post("/api/chat/send", { text: "go", files: [{ name: "x.csv", text: "a\u0000b" }] })).status === 400);
check("unrecognised files are refused with an explanation", /Could not find/.test((await post("/api/chat/send", { text: "go", files: [{ name: "x.csv", text: "foo,bar\n1,2" }] })).body));
check("two files of the same kind are refused", (await post("/api/chat/send", { text: "go", files: [{ name: "a.csv", text: "ticket_no,discount\n1,5" }, { name: "b.csv", text: "ticket_no,discount\n2,6" }] })).status === 400);
check("choosing a model that is not configured is refused", (await post("/api/chat/new", { model: "evil/not-a-model" })).status === 400);
check("approving a call that is not pending is refused", (await post("/api/chat/decide", { callId: "y", allow: true })).status === 404);
check("source view refuses a folder outside the inputs", (await raw(UI_PORT, "/api/source?folder=..%2F..&file=group.csv", { headers: H() })).status === 400);
check("source view refuses files other than the three CSVs", (await raw(UI_PORT, "/api/source?folder=cases%2Fsample_1_normal&file=..%2F..%2F.env", { headers: H() })).status === 400);
check("static files cannot escape the public folder", [404, 400].includes((await raw(UI_PORT, "/..%2F.env", { headers: H() })).status));
check("request bodies over 4 MB are refused", (await post("/api/chat/send", "x".repeat(4_300_000))).status === 413);

console.log(`\n${pass}/${pass + fail} security checks passed.`);
process.exit(fail ? 1 : 0);
