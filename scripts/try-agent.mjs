import { runAgent, instructionFor } from "../src/agent-client.mjs";

const folder = process.argv[2] ?? "cases/sample_1_normal";
const deny = process.argv.includes("--deny");
const t0 = Date.now();
const approvals = [];
const res = await runAgent({
  instruction: instructionFor(folder),
  onEvent(ev) {
    if (ev.type === "session") console.log(`session ${ev.url} model ${ev.model}`);
    if (ev.type === "retry") console.log(`retry ${ev.attempt}: ${ev.reason}`);
    if (ev.type === "thread.created") console.log(`subagent thread: ${ev.name ?? ev.threadId ?? ""}`);
  },
  decide(call) {
    approvals.push(call.name);
    console.log(`approval asked: ${call.name} ${JSON.stringify(call.args)}`);
    return call.kind === "approval" ? { allow: !deny } : { content: "No answer is available." };
  },
});
console.log("\n--- final answer ---\n" + (res.output ?? ""));
console.log(`\nstatus ${res.status}${res.message ? ` (${res.message})` : ""} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`tool calls: ${res.toolCalls.join(", ")}`);
console.log(`approvals: ${approvals.join(", ") || "none"}`);
console.log(`metrics: ${JSON.stringify(res.metrics ?? {})}`);
