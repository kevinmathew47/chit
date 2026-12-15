import { TrueForge, isEventDelta, mergeEventDelta } from "@truefoundry/trueforge-sdk";
import { TRUEFORGE_URL, MCP_NAME, AGENT_NAME, modelConfig, agentManifest } from "./env.mjs";

export const instructionFor = (folder) => `Settle the auction in ${folder}`;
export const messageWithInput = (text, folder) => `${(text || "Settle this auction").trim()}\n\nInput folder: ${folder}`;

const TRANSIENT = /high demand|overloaded|unavailable|rate.?limit|\b429\b|\b50[0-9]\b|timed? ?out|try again|ECONNRESET|socket hang up/i;
const RETRIES = Number(process.env.MODEL_RETRIES ?? 2);
const SWITCH_MODEL = /\b40[1-4]\b|credit|quota|insufficient|billing|api.?key|unauthori[sz]ed|forbidden|not.?found|no such model|invalid model|model.*(unavailable|not supported)|exceed/i;

export async function availableModels(tf = new TrueForge({ baseUrl: TRUEFORGE_URL })) {
  return (await tf.models.list()).data.map((m) => m.name);
}

export async function modelChain(tf, preferred) {
  const available = await availableModels(tf);
  if (process.env.MODEL_CHAIN) return process.env.MODEL_CHAIN.split(",").map((m) => m.trim()).filter(Boolean);
  if (process.env.MODEL && !preferred) return [process.env.MODEL];
  const order = (modelConfig().order ?? []).filter((m) => available.includes(m));
  const head = preferred && available.includes(preferred) ? [preferred] : [];
  return [...new Set([...head, ...order, ...available])];
}

export async function pickModel(tf) {
  return (await modelChain(tf))[0];
}

function parseArgs(raw) {
  let args = {};
  try { args = JSON.parse(raw || "{}"); } catch {}
  return args;
}

function resolveCalls(event, events) {
  return (event.toolCalls ?? []).map((ref) => {
    const msg = events.get(ref.sourceEventId);
    const call = msg?.toolCalls?.find((tc) => tc.id === ref.id);
    let args = parseArgs(call?.function?.arguments);
    let name = call?.toolInfo?.name ?? call?.function?.name ?? "unknown";
    if (name === "call_tool" && args.tool_name) {
      name = args.tool_name;
      const inner = args.arguments ?? args.args ?? {};
      args = typeof inner === "string" ? parseArgs(inner) : inner;
    }
    return { id: ref.id, threadId: event.threadId ?? "main", name, args, kind: event.type === "tool.approval_required" ? "approval" : "response" };
  });
}

export async function createConversation({ decide, onEvent, preferredModel } = {}) {
  const tf = new TrueForge({ baseUrl: TRUEFORGE_URL, timeoutInSeconds: 900, maxRetries: 0 });
  const chain = await modelChain(tf, preferredModel);
  if (!chain.length) throw new Error("No model is configured in TrueForge. Add a key to .env and run npm start again.");
  let idx = 0, sessionId = null, turns = 0, lastFolder = null;
  let events = new Map(), pending = [], turnId, lastEventId;
  const toolCalls = [];

  const open = async () => {
    let data;
    for (;;) {
      try { ({ data } = await tf.sessions.create({ agent: { spec: agentManifest(chain[idx]).manifest } })); break; }
      catch (e) {
        if (idx >= chain.length - 1) throw e;
        onEvent?.({ type: "fallback", from: chain[idx], to: chain[idx + 1], reason: `could not start a session: ${e.message}` });
        idx++;
      }
    }
    sessionId = data.id;
    events = new Map();
    pending = [];
    turns = 0;
    onEvent?.({ type: "session", sessionId, url: `${TRUEFORGE_URL}/sessions/${sessionId}`, model: chain[idx] });
  };

  const consume = async (stream) => {
    for await (const ev of stream) {
      lastEventId = ev.id;
      if (ev.type === "turn.created") turnId = ev.turnId;
      if (isEventDelta(ev)) { const base = events.get(ev.id); if (base) mergeEventDelta(base, ev); }
      else events.set(ev.id, ev);
      onEvent?.(ev);
      if (ev.type === "tool.approval_required" || ev.type === "tool.response_required") pending.push(ev);
      if (ev.type === "turn.update" && ev.state?.status === "paused") return "paused";
      if (ev.type === "turn.done") {
        const st = ev.state ?? {};
        return { status: st.status === "done" ? "done" : st.status ?? "error", output: st.output?.content ?? "", message: st.message, metrics: st.metrics };
      }
    }
    return "paused";
  };

  const runTurn = async (content) => {
    let result = await consume(await tf.sessions.createTurnStream(sessionId, { input: [{ type: "user.message", content }] }, { timeoutInSeconds: 900 }));
    while (result === "paused") {
      const calls = pending.splice(0).flatMap((p) => resolveCalls(p, events));
      if (!calls.length) return { status: "error", message: "Turn paused for input this client cannot provide." };
      const answers = [];
      for (const call of calls) {
        const d = await decide(call);
        if (call.kind === "approval") answers.push({ type: "user.tool_approval", threadId: call.threadId, toolCallId: call.id, approval: d.allow ? { status: "allow" } : { status: "deny", reason: d.reason ?? "Denied by the user." } });
        else answers.push({ type: "user.tool_response", threadId: call.threadId, toolCallId: call.id, content: d.content ?? "" });
      }
      const resume = await tf.sessions.subscribeToTurn(sessionId, turnId, { afterEventId: lastEventId }, { timeoutInSeconds: 900 });
      await tf.sessions.createTurnEvents(sessionId, turnId, { events: answers });
      result = await consume(resume);
    }
    return result;
  };

  const collectCalls = () => {
    const names = [];
    for (const ev of events.values()) {
      if (ev.type !== "model.message") continue;
      for (const tc of ev.toolCalls ?? []) {
        let n = tc.toolInfo?.name ?? tc.function?.name;
        if (n === "call_tool") n = parseArgs(tc.function?.arguments).tool_name ?? n;
        names.push(n);
      }
    }
    return names;
  };

  const send = async (text) => {
    if (!sessionId) await open();
    const t0 = Date.now();
    const earlierTurns = turns;
    const folderMatch = /Input folder: (.+)$/m.exec(text);
    if (folderMatch) lastFolder = folderMatch[1].trim();
    let result, message = text;
    for (;;) {
      try { result = await runTurn(message); } catch (e) { result = { status: "error", message: e.message }; }
      for (let attempt = 1; attempt <= RETRIES && result.status === "error" && TRANSIENT.test(result.message ?? "") && !SWITCH_MODEL.test(result.message ?? ""); attempt++) {
        const wait = 3000 * attempt;
        onEvent?.({ type: "retry", attempt, wait, reason: result.message });
        await new Promise((r) => setTimeout(r, wait));
        try { result = await runTurn("The model service failed for a moment. Continue from where you stopped. Do not repeat actions that already succeeded."); }
        catch (e) { result = { status: "error", message: e.message }; }
      }
      const failed = result.status === "error" && (SWITCH_MODEL.test(result.message ?? "") || TRANSIENT.test(result.message ?? ""));
      if (!failed || idx >= chain.length - 1) break;
      onEvent?.({ type: "fallback", from: chain[idx], to: chain[idx + 1], reason: result.message });
      idx++;
      await open();
      turns = earlierTurns;
      if (earlierTurns > 0 && lastFolder && !folderMatch) message = `${text}\n\nInput folder: ${lastFolder}\nThe earlier messages in this chat were answered by another model that became unavailable. Call settle_auction on this folder again if you need the figures. Payouts and notices already made are recorded and cannot repeat.`;
      else message = text;
    }
    turns++;
    const calls = collectCalls();
    toolCalls.splice(0, toolCalls.length, ...calls);
    return { ...result, sessionId, url: `${TRUEFORGE_URL}/sessions/${sessionId}`, model: chain[idx], toolCalls: [...calls], seconds: (Date.now() - t0) / 1000 };
  };

  return {
    send,
    get sessionId() { return sessionId; },
    get model() { return chain[idx]; },
    get url() { return sessionId ? `${TRUEFORGE_URL}/sessions/${sessionId}` : null; },
    async cancel() { if (sessionId) { try { await tf.sessions.cancel(sessionId, {}, { timeoutInSeconds: 5, maxRetries: 0 }); } catch {} } },
  };
}

export async function runAgent({ instruction, decide, onEvent, preferredModel }) {
  const conv = await createConversation({ decide, onEvent, preferredModel });
  return conv.send(instruction);
}

export { MCP_NAME, AGENT_NAME };
