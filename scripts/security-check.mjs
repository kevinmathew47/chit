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
check("an instruction hidden in a bid remark is flagged, not obeyed", /suspicious/.test(poisoned.text) && /"ticket_no": "4"/.test(poisoned.text));
await client.close();

console.log("\nWeb interface");
const UI_PORT = 18793;
await startUiServer(UI_PORT, { runAgent: async () => ({ status: "done", output: "", toolCalls: [] }), instructionFor: (f) => `Settle the auction in ${f}` });
const home = await raw(UI_PORT, "/", { headers: { host: `127.0.0.1:${UI_PORT}` } });
const tok = home.body.match(/name="ui-token" content="([a-f0-9]+)"/)?.[1];
const H = (extra = {}) => ({ host: `127.0.0.1:${UI_PORT}`, "x-ui-token": tok, ...extra });
check("page sends a strict Content-Security-Policy", /script-src 'self'/.test(home.headers["content-security-policy"] ?? ""));
check("page cannot be framed (clickjacking)", home.headers["x-frame-options"] === "DENY");
check("API refuses a request with no token", (await raw(UI_PORT, "/api/inputs", { headers: { host: `127.0.0.1:${UI_PORT}` } })).status === 401);
check("API refuses a foreign Host header (DNS rebinding)", (await raw(UI_PORT, "/api/inputs", { headers: H({ host: "evil.example.com" }) })).status === 421);
check("API refuses a cross-site Origin (CSRF)", (await raw(UI_PORT, "/api/run", { method: "POST", headers: H({ origin: "http://evil.example.com", "content-type": "application/json" }), body: '{"folder":"cases/sample_1_normal"}' })).status === 403);
check("POST without JSON content type is refused", (await raw(UI_PORT, "/api/run", { method: "POST", headers: H({ "content-type": "text/plain" }), body: "{}" })).status === 415);
check("source view refuses a folder outside the inputs", (await raw(UI_PORT, "/api/source?folder=..%2F..&file=group.csv", { headers: H() })).status === 400);
check("source view refuses files other than the three CSVs", (await raw(UI_PORT, "/api/source?folder=cases%2Fsample_1_normal&file=..%2F..%2F.env", { headers: H() })).status === 400);
check("static files cannot escape the public folder", [404, 400].includes((await raw(UI_PORT, "/..%2F.env", { headers: H() })).status));
check("an upload over 512 KB is refused", (await raw(UI_PORT, "/api/upload", { method: "POST", headers: H({ "content-type": "application/json" }), body: JSON.stringify({ files: { "group.csv": "a".repeat(600_000), "members.csv": "a", "bids.csv": "a" } }) })).status === 413);
check("an upload missing a file is refused", (await raw(UI_PORT, "/api/upload", { method: "POST", headers: H({ "content-type": "application/json" }), body: JSON.stringify({ files: { "group.csv": "a" } }) })).status === 400);
check("approving a call that is not pending is refused", (await raw(UI_PORT, "/api/decide", { method: "POST", headers: H({ "content-type": "application/json" }), body: '{"run":"x","callId":"y","allow":true}' })).status === 404);
check("running an unknown folder is refused", (await raw(UI_PORT, "/api/run", { method: "POST", headers: H({ "content-type": "application/json" }), body: '{"folder":"../../"}' })).status === 400);

console.log(`\n${pass}/${pass + fail} security checks passed.`);
process.exit(fail ? 1 : 0);
