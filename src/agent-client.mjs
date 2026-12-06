import { TrueForge, isEventDelta, mergeEventDelta } from "@truefoundry/trueforge-sdk";
import { TRUEFORGE_URL, MCP_NAME, AGENT_NAME, modelConfig, agentManifest } from "./env.mjs";

export const instructionFor = (folder) => `Settle the auction in ${folder}`;

const TRANSIENT = /high demand|overloaded|unavailable|rate.?limit|\b429\b|\b50[0-9]\b|timed? ?out|try again|ECONNRESET|socket hang up/i;
const SWITCH_MODEL = /\b40[1-4]\b|credit|quota|insufficient|billing|api.?key|unauthori[sz]ed|forbidden|not.?found|no such model|invalid model|model.*(unavailable|not supported)|exceed/i;

export async function modelChain(tf) {
  const available = (await tf.models.list()).data.map((m) => m.name);
  if (process.env.MODEL_CHAIN) return process.env.MODEL_CHAIN.split(",").map((m) => m.trim()).filter(Boolean);
  if (process.env.MODEL) return [process.env.MODEL];
  const order = (modelConfig().order ?? []).filter((m) => available.includes(m));
  return [...new Set([...order, ...available])];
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

async function runOnModel(tf, model, { instruction, decide, onEvent }) {
  const spec = agentManifest(model).manifest;
  const { data } = await tf.sessions.create({ agent: { spec } });
  const sessionId = data.id;
  onEvent?.({ type: "session", sessionId, url: `${TRUEFORGE_URL}/sessions/${sessionId}`, model });

  const events = new Map();
  const pending = [];
  let turnId, lastEventId;

  const consume = async (stream) => {
    for await (const ev of stream) {
      lastEventId = ev.id;
      if (ev.type === "turn.created") turnId = ev.turnId;
      if (isEventDelta(ev)) {
        const base = events.get(ev.id);
        if (base) mergeEventDelta(base, ev);
      } else events.set(ev.id, ev);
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
        if (call.kind === "approval") {
          answers.push({ type: "user.tool_approval", threadId: call.threadId, toolCallId: call.id, approval: d.allow ? { status: "allow" } : { status: "deny", reason: d.reason ?? "Denied by the user." } });
        } else {
          answers.push({ type: "user.tool_response", threadId: call.threadId, toolCallId: call.id, content: d.content ?? "" });
        }
      }
      const resume = await tf.sessions.subscribeToTurn(sessionId, turnId, { afterEventId: lastEventId }, { timeoutInSeconds: 900 });
      await tf.sessions.createTurnEvents(sessionId, turnId, { events: answers });
      result = await consume(resume);
    }
    return result;
  };

  let result;
  try { result = await runTurn(instruction); }
  catch (e) { result = { status: "error", message: e.message }; }
  for (let attempt = 1; attempt <= 4 && result.status === "error" && TRANSIENT.test(result.message ?? "") && !SWITCH_MODEL.test(result.message ?? ""); attempt++) {
    const wait = 4000 * attempt;
    onEvent?.({ type: "retry", attempt, wait, reason: result.message });
    await new Promise((r) => setTimeout(r, wait));
    try { result = await runTurn("The model service failed for a moment. Continue the task from where you stopped. Do not repeat actions that already succeeded."); }
    catch (e) { result = { status: "error", message: e.message }; }
  }
  const toolCalls = [];
  for (const ev of events.values()) {
    if (ev.type !== "model.message") continue;
    for (const tc of ev.toolCalls ?? []) {
      let n = tc.toolInfo?.name ?? tc.function?.name;
      if (n === "call_tool") n = parseArgs(tc.function?.arguments).tool_name ?? n;
      toolCalls.push(n);
    }
  }
  return { ...result, sessionId, url: `${TRUEFORGE_URL}/sessions/${sessionId}`, model, toolCalls };
}

export async function runAgent({ instruction, decide, onEvent }) {
  const tf = new TrueForge({ baseUrl: TRUEFORGE_URL, timeoutInSeconds: 900, maxRetries: 0 });
  const chain = await modelChain(tf);
  if (!chain.length) throw new Error("No model configured in TrueForge. Fill in .env and run npm start.");
  let last;
  const tried = [];
  for (let i = 0; i < chain.length; i++) {
    last = await runOnModel(tf, chain[i], { instruction, decide, onEvent });
    tried.push(last.toolCalls);
    if (last.status !== "error" || !SWITCH_MODEL.test(last.message ?? "") || i === chain.length - 1) break;
    onEvent?.({ type: "fallback", from: chain[i], to: chain[i + 1], reason: last.message });
  }
  return { ...last, toolCalls: tried.flat(), modelsTried: chain.slice(0, tried.length) };
}

export { MCP_NAME, AGENT_NAME };
