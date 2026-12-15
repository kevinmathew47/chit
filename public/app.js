{
  const TOKEN = document.querySelector('meta[name="ui-token"]').content;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const inr = (p) => {
    if (typeof p !== "number" || !Number.isFinite(p)) return "-";
    const neg = p < 0, a = Math.abs(Math.round(p)), r = String(Math.floor(a / 100));
    const rest = r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
    return `${neg ? "-" : ""}₹${rest ? rest + "," : ""}${r.slice(-3)}.${String(a % 100).padStart(2, "0")}`;
  };
  const api = async (path, opts = {}) => {
    const res = await fetch(path, { ...opts, headers: { "x-ui-token": TOKEN, ...(opts.body ? { "content-type": "application/json" } : {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  };

  const LABELS = {
    list_inputs: "Looked up the loaded inputs",
    preview_csv: "Read part of an input file",
    settle_auction: "Settled the auction with the rules engine",
    create_sub_agent: "Checker subagent reported back",
    verify_settlement: "Independent recomputation by the checker",
    get_dues: "Read each member's dues",
    check_report: "Checked the draft report against the tool results",
  };
  const VERDICT = { VALID: ["valid", "valid"], SUPERSEDED: ["superseded", "sup"], INVALID_AMOUNT: ["invalid amount", "rej"], UNKNOWN_TICKET: ["unknown ticket", "rej"], PRIZED_SUBSCRIBER: ["already prized", "rej"], DEFAULTING_SUBSCRIBER: ["defaulter", "rej"], ABOVE_CAP: ["above cap", "rej"], BELOW_COMMISSION: ["below commission", "rej"] };

  const WELCOME = document.getElementById("welcome").outerHTML;
  let folder = null, busy = false, pendingFiles = [], pendingSample = null, agentEl = null, streamText = "", es = null;

  const showError = (m) => { $("error").textContent = m || ""; };

  const md = (src) => {
    const lines = esc(src).split(/\r?\n/);
    const out = [];
    const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>").replace(/₹\s?[\d,]+(?:\.\d{1,2})?/g, (m) => `<span class="amt">${m}</span>`);
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^\s*\|/.test(l) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
        const cells = (x) => x.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
        const head = cells(l);
        i += 2;
        const body = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(cells(lines[i++]));
        out.push(`<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
        continue;
      }
      const h = l.match(/^#{1,4}\s+(.*)/);
      if (h) out.push(`<h4>${inline(h[1])}</h4>`);
      else if (/^\s*[-*]\s+/.test(l)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(`<li>${inline(lines[i++].replace(/^\s*[-*]\s+/, ""))}</li>`);
        out.push(`<ul>${items.join("")}</ul>`);
        continue;
      } else if (/^\s*\d+\.\s+/.test(l)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) items.push(`<li>${inline(lines[i++].replace(/^\s*\d+\.\s+/, ""))}</li>`);
        out.push(`<ol>${items.join("")}</ol>`);
        continue;
      } else if (/^-{3,}$/.test(l.trim())) out.push("<hr>");
      else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
      i++;
    }
    return out.join("");
  };

  const sourceButtons = (text) => {
    const out = [];
    const re = /([a-z_]+\.csv) row (\d+)/g;
    let m;
    while ((m = re.exec(String(text ?? "")))) out.push(`<button class="src" type="button" data-file="${esc(m[1])}" data-row="${esc(m[2])}">${esc(m[1])} row ${esc(m[2])}</button>`);
    return out.join(" ");
  };

  async function openSource(file, rows) {
    if (!folder) return;
    try {
      const { rows: data } = await api(`/api/source?folder=${encodeURIComponent(folder)}&file=${encodeURIComponent(file)}`);
      $("srcTitle").textContent = file;
      const hits = new Set(rows.map(Number));
      const head = data[0] ?? [];
      $("srcTbl").innerHTML = `<thead><tr><th>Row</th>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${data.slice(1).map((r, i) => `<tr class="${hits.has(i + 2) ? "hit" : ""}" ${hits.has(i + 2) ? 'id="srcHit"' : ""}><td>${i + 2}</td>${head.map((_, j) => `<td>${esc(r[j] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>`;
      $("sourceDlg").showModal();
      $("srcHit")?.scrollIntoView({ block: "center" });
    } catch (e) { showError(e.message); }
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button.src, button.fig[data-file], .filebtns button[data-file]");
    if (!b) return;
    openSource(b.dataset.file, (b.dataset.rows ?? b.dataset.row ?? "").split(",").filter(Boolean));
  });
  $("srcClose").addEventListener("click", () => $("sourceDlg").close());

  function clearResults(message) {
    $("banner").className = "banner idle";
    $("banner").innerHTML = `<div class="btitle">Results appear here</div><div class="btext">${esc(message ?? "The rules engine computes every figure and the model explains it. Click any amount to open the file at the row it came from.")}</div>`;
    for (const id of ["figs", "checks"]) $(id).innerHTML = "";
    for (const id of ["bidsPanel", "warnPanel", "duesPanel", "filesPanel", "auditPanel"]) $(id).hidden = true;
  }

  function showFiles() {
    if (!folder) return;
    $("filesPanel").hidden = false;
    $("filesMeta").textContent = folder.replace(/^cases\//, "");
    $("fileBtns").innerHTML = ["group.csv", "members.csv", "bids.csv"].map((f) => `<button type="button" data-file="${f}">${f}</button>`).join("");
  }

  async function refreshReport() {
    if (!folder) return;
    try { renderReport(await api(`/api/report?folder=${encodeURIComponent(folder)}`)); } catch {}
  }

  function renderReport(r) {
    latestReport = r;
    document.querySelectorAll(".msg.agent.final").forEach((el) => { if (el.dataset.folder === r.folder) checkAmounts(el); });
    const b = $("banner");
    if (r.status === "BLOCKED") {
      b.className = "banner bad";
      b.innerHTML = `<div class="btitle">Stopped: the input cannot be settled</div><div class="btext">Nothing was paid and no notice was sent.</div><ul>${r.blocking.map((x) => `<li>${esc(x)} ${sourceButtons(x)}</li>`).join("")}</ul>`;
    } else if (r.status === "NEEDS_DECISION") {
      b.className = "banner warn";
      b.innerHTML = `<div class="btitle">${r.decision === "TIE_NEEDS_LOT" ? "Tie: the foreman must draw lots" : "No valid bid: the foreman must decide"}</div><div class="btext">${esc(r.message)}</div>${r.tied ? `<ul>${r.tied.map((t) => `<li>Ticket ${esc(t.ticket_no)}, ${esc(t.member_name)}: ${inr(t.discount)} ${sourceButtons(t.source)}</li>`).join("")}</ul>` : ""}`;
    } else {
      const p = r.payout;
      b.className = `banner ${p.status === "PAYABLE" ? "ok" : "warn"}`;
      b.innerHTML = `<div class="btitle">Ticket ${esc(r.winner.ticket_no)}, ${esc(r.winner.member_name)}, wins at a discount of ${inr(r.figures.discount)}</div><div class="btext">Group ${esc(r.group.group_id)}, month ${esc(r.group.auction_month)} of ${esc(r.group.duration_months)}, ${esc(r.group.tickets)} tickets of ${inr(r.group.instalment)}. ${p.status === "PAYABLE" ? `Payout of ${inr(p.amount)} is payable.` : `Payout is on hold: ${esc(p.reason)}.`}</div>`;
    }
    if (r.status === "SETTLED") {
      const f = r.figures, g = r.group;
      const rowsOf = (s) => (String(s ?? "").match(/row (\d+)/g) ?? []).map((x) => x.replace("row ", "")).join(",");
      const fig = (k, v, s, file, rows, cls = "") => `<button type="button" class="fig ${cls}" data-file="${esc(file)}" data-rows="${esc(rows)}" title="Show the source row"><span class="k">${esc(k)}</span><span class="v">${v}</span><span class="s">${esc(s)}</span></button>`;
      $("figs").innerHTML = [
        fig("Gross chit amount", inr(f.gross_chit_amount), `${g.tickets} tickets × ${inr(g.instalment)}`, "group.csv", rowsOf(g.sources.gross_chit_amount)),
        fig("Winning discount", inr(f.discount), r.winner.source, "bids.csv", rowsOf(r.winner.source)),
        fig("Net chit amount", inr(f.net_chit_amount), "gross minus discount", "bids.csv", rowsOf(r.winner.source)),
        fig(`Foreman's commission (${g.commission_pct}%)`, inr(f.commission), g.sources.commission, "group.csv", rowsOf(g.sources.commission)),
        fig("Share of discount per ticket", inr(f.share_of_discount_per_ticket), `${f.recipients} tickets share ${inr(f.distributable_discount)}`, "group.csv", ""),
        fig("Total collections", inr(f.total_collections), "this month, all members", "members.csv", ""),
        fig(r.payout.status === "PAYABLE" ? "Payout to the winner" : "Payout on hold", inr(r.payout.amount), r.payout.mode.replaceAll("_", " ").toLowerCase(), "members.csv", rowsOf(r.winner.member_source), r.payout.status === "PAYABLE" ? "hero" : "hold"),
      ].join("") + (r.true_cost ? `<div class="fig cost" title="${esc(r.true_cost.formula)}"><span class="k">True cost of taking the prize early</span><span class="v">${esc(r.true_cost.monthly_rate)}<small> a month</small></span><span class="s">about ${esc(r.true_cost.annual_rate)} a year · ${esc(r.true_cost.months_early)} months early · estimate</span></div>` : "");
      const checks = [[r.figures.check_collections_minus_net_equals_commission_plus_residue, "Books balance", "collections − payout = commission + rounding"]];
      if (r.verification) checks.push([r.verification.agrees, r.verification.agrees ? "Independent check agrees" : "Independent check disagrees", r.verification.agrees ? "checker subagent recomputed every figure" : r.verification.problems.join("; ")]);
      else checks.push([null, "Independent check pending", "runs before any payout"]);
      const tx = r.payout_tx;
      if (r.payout.status === "HOLD") checks.push([null, "Payout held", "not paid; security or consent is missing"]);
      else checks.push([tx ? true : null, tx ? `Paid ${tx.amount} to ticket ${tx.to_ticket}` : "Payout not made yet", tx ? `${tx.id}, mock bank` : "waits for your approval"]);
      if (r.report_check) checks.push([r.report_check.verdict === "PASS", r.report_check.verdict === "PASS" ? "Report check passed" : "Report check found issues", r.report_check.verdict === "PASS" ? `${r.report_check.amounts_checked} amounts and ${r.report_check.citations_checked} row citations verified by code` : r.report_check.issues.slice(0, 3).join("; ")]);
      checks.push([r.notices_sent ? true : null, r.notices_sent ? "Dues notices sent" : "Dues notices not sent yet", r.notices_sent ? "mock outbox, one per member" : "waits for your approval"]);
      $("checks").innerHTML = checks.map(([ok, t, s]) => `<div class="check"><span class="dot ${ok === true ? "ok" : ok === false ? "bad" : ""}" aria-hidden="true">${ok === true ? "✓" : ok === false ? "!" : ""}</span><div><div class="tl-title">${esc(t)}</div><div class="tl-sub">${esc(s)}</div></div></div>`).join("");
    } else { $("figs").innerHTML = ""; $("checks").innerHTML = ""; }
    if (r.bids?.length) {
      $("bidsPanel").hidden = false;
      const rej = r.bids.filter((x) => !["VALID", "SUPERSEDED"].includes(x.verdict)).length;
      $("bidsMeta").textContent = `${r.bids.length} bids, ${rej} rejected`;
      $("bidsTbl").innerHTML = `<thead><tr><th>Bid</th><th>Ticket</th><th>Member</th><th class="n">Discount</th><th>Verdict</th><th>Source</th></tr></thead><tbody>${r.bids.map((x) => {
        const win = r.winner && x.source === r.winner.source;
        const [label, cls] = win ? ["winner", "win"] : VERDICT[x.verdict] ?? [x.verdict, "sup"];
        return `<tr class="${win ? "win" : ""}"><td>${esc(x.bid_no)}</td><td>${esc(x.ticket_no)}</td><td>${esc(x.member_name ?? "-")}</td><td class="n">${inr(x.discount)}</td><td><span class="chip ${cls}">${esc(label)}</span>${x.reason ? `<div class="reason">${esc(x.reason)}</div>` : ""}${x.law ? `<div class="law">${esc(x.law)}</div>` : ""}</td><td>${sourceButtons(x.source)}</td></tr>`;
      }).join("")}</tbody>`;
    } else $("bidsPanel").hidden = true;
    if (r.warnings?.length) {
      $("warnPanel").hidden = false;
      $("warnings").innerHTML = r.warnings.map((w) => `<li class="${/suspicious/i.test(w) ? "sus" : ""}">${esc(w)} ${sourceButtons(w)}</li>`).join("");
    } else $("warnPanel").hidden = true;
    if (r.dues?.length) {
      $("duesPanel").hidden = false;
      const tot = (k) => r.dues.reduce((a, d) => a + d[k], 0);
      $("duesMeta").textContent = `${r.dues.length} members`;
      $("duesTbl").innerHTML = `<thead><tr><th>Ticket</th><th>Member</th><th class="n">Instalment</th><th class="n">Share of discount</th><th class="n">Due now</th><th class="n">Arrears</th><th>Source</th></tr></thead><tbody>${r.dues.map((d) => `<tr class="${r.winner?.ticket_no === d.ticket_no ? "win" : ""}"><td>${esc(d.ticket_no)}</td><td>${esc(d.member_name)}</td><td class="n">${inr(d.instalment)}</td><td class="n">${inr(d.share_of_discount)}</td><td class="n">${inr(d.due_this_month)}</td><td class="n">${inr(d.arrears)}</td><td>${sourceButtons(d.source)}</td></tr>`).join("")}</tbody><tfoot><tr><td colspan="2">Total</td><td class="n">${inr(tot("instalment"))}</td><td class="n">${inr(tot("share_of_discount"))}</td><td class="n">${inr(tot("due_this_month"))}</td><td class="n">${inr(tot("arrears"))}</td><td></td></tr></tfoot>`;
    } else $("duesPanel").hidden = true;
    if (r.audit?.length) {
      $("auditPanel").hidden = false;
      $("auditMeta").textContent = `${r.audit.length} events, out/audit.jsonl`;
      const who = (e) => (e.actor === "foreman" ? "You" : "Tool");
      const what = (e) => (e.actor === "foreman" ? `${e.note.startsWith("approved") ? "Approved" : "Denied"} ${e.tool === "release_payout" ? "the payout" : e.tool === "send_dues_notices" ? "the dues notices" : e.tool}` : `${e.tool}${e.ok ? "" : " refused"}`);
      $("auditList").innerHTML = r.audit.slice().reverse().map((e) => `<li class="${e.ok ? "" : "bad"}"><span class="at">${esc(new Date(e.at).toLocaleTimeString("en-IN", { hour12: false }))}</span><span class="who ${e.actor}">${who(e)}</span><span>${esc(what(e))}${e.note && e.actor !== "foreman" ? ` <span class="tl-sub">${esc(e.note)}</span>` : ""}</span></li>`).join("");
    } else $("auditPanel").hidden = true;
    showFiles();
  }

  let latestReport = null;
  function knownAmounts(r) {
    const set = new Set();
    const walk = (v) => {
      if (typeof v === "number" && Number.isInteger(v) && v >= 0) set.add(inr(v));
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
      else if (typeof v === "string") (v.match(/₹[\d,]+\.\d{2}/g) ?? []).forEach((m) => set.add(m));
    };
    walk(r);
    if (r?.dues) for (const k of ["instalment", "share_of_discount", "due_this_month", "arrears", "total_payable"]) set.add(inr(r.dues.reduce((a, d) => a + (d[k] ?? 0), 0)));
    return set;
  }
  function checkAmounts(el) {
    if (!el || !latestReport || el.dataset.folder !== latestReport.folder) return;
    const known = knownAmounts(latestReport);
    const spans = [...el.querySelectorAll(".amt")];
    for (const sp of spans) sp.classList.remove("ok", "unverified");
    let bad = 0;
    for (const sp of spans) {
      const norm = sp.textContent.replace(/\s/g, "");
      const full = /\.\d{2}$/.test(norm) ? norm : norm + ".00";
      if (known.has(full)) { sp.classList.add("ok"); sp.title = "Matches a figure from the tools"; }
      else { sp.classList.add("unverified"); sp.title = "This amount was not produced by any tool. Check it against the results panel."; bad++; }
    }
    const meta = el.querySelector(".metaline");
    meta?.querySelector(".amtcheck")?.remove();
    if (spans.length && meta) meta.insertAdjacentHTML("afterbegin", bad ? `<span class="amtcheck bad">${bad} of ${spans.length} amounts not from the tools</span>` : (spans.length === 1 ? `<span class="amtcheck ok">The amount matches the tools</span>` : `<span class="amtcheck ok">All ${spans.length} amounts match the tools</span>`));
  }

  const nearBottom = () => { const m = $("messages"); return m.scrollHeight - m.scrollTop - m.clientHeight < 140; };
  let stick = true;
  $("messages").addEventListener("scroll", () => { stick = nearBottom(); if (stick) $("jumpBtn").hidden = true; }, { passive: true });
  const scrollChat = (force = false) => {
    const m = $("messages");
    if (force || stick) { m.scrollTop = m.scrollHeight; stick = true; $("jumpBtn").hidden = true; }
    else $("jumpBtn").hidden = false;
  };
  $("jumpBtn").addEventListener("click", () => scrollChat(true));
  const addNode = (html, cls) => {
    $("welcome")?.remove();
    const div = document.createElement("div");
    div.className = cls;
    div.innerHTML = html;
    $("messages").append(div);
    scrollChat();
    return div;
  };

  function newAgentBubble() {
    streamText = "";
    agentEl = addNode(`<div class="who">Agent</div><div class="bubble"><ul class="steps"></ul><div class="thinking"><span class="dot run" aria-hidden="true"></span><span>Working…</span></div><div class="answer md"></div><div class="metaline"></div></div>`, "msg agent");
  }
  const steps = () => agentEl?.querySelector(".steps");
  function addStep(title, state = "ok", tag = "") {
    if (!agentEl) newAgentBubble();
    const li = document.createElement("li");
    li.innerHTML = `<span class="dot ${state}" aria-hidden="true">${state === "ok" ? "✓" : state === "bad" ? "!" : state === "ask" ? "?" : ""}</span><div>${esc(title)}${tag ? `<span class="tag">${esc(tag)}</span>` : ""}</div>`;
    steps().append(li);
    scrollChat();
    return li;
  }

  function approvalCard(ev) {
    if (!agentEl) newAgentBubble();
    const li = document.createElement("li");
    const what = ev.name === "release_payout" ? "payout to the winner" : ev.name === "send_dues_notices" ? "dues notices to members" : esc(ev.name);
    pending.set(ev.callId, { what, summary: ev.summary });
    renderDock();
    li.innerHTML = `<span class="dot ask" aria-hidden="true">?</span><div class="approval" id="ap-${esc(ev.callId)}"><div class="q">Approval needed: ${ev.name === "release_payout" ? "payout to the winner" : ev.name === "send_dues_notices" ? "dues notices to members" : esc(ev.name)}</div><div>${esc(ev.summary)}</div><div class="tl-sub">TrueForge tool approval. Nothing happens until you decide.</div><div class="row"><button class="btn approve" type="button" data-call="${esc(ev.callId)}" data-allow="1">Approve</button><button class="btn deny" type="button" data-call="${esc(ev.callId)}" data-allow="0">Deny</button></div></div>`;
    steps().append(li);
    scrollChat();
  }
  const pending = new Map();
  function renderDock() {
    const d = $("approvalDock");
    if (!pending.size) { d.hidden = true; d.innerHTML = ""; return; }
    d.innerHTML = [...pending].map(([id, p]) => `<div class="dq"><span class="dot ask" aria-hidden="true">?</span>Approval needed: ${p.what}</div><div class="ds">${esc(p.summary)}</div><div class="row"><button class="btn approve" type="button" data-call="${esc(id)}" data-allow="1">Approve</button><button class="btn deny" type="button" data-call="${esc(id)}" data-allow="0">Deny</button></div>`).join('<hr>');
    d.hidden = false;
  }
  const pickSample = (folderName, label) => {
    pendingSample = { folder: folderName, label };
    pendingFiles = [];
    renderAttached();
    document.querySelectorAll(".libitem").forEach((x) => x.classList.toggle("on", x.dataset.folder === folderName));
    if (!$("text").value.trim()) $("text").value = "Settle this auction";
    $("text").focus({ preventScroll: true });
  };
  document.addEventListener("click", async (e) => {
    const s = e.target.closest(".samples button[data-folder], .libitem[data-folder]");
    if (s) { if (!busy) pickSample(s.dataset.folder, s.dataset.label || s.textContent.trim()); else showError("Wait for the agent to finish, or press Stop."); return; }
    const b = e.target.closest("button[data-call]");
    if (!b) return;
    const id = b.dataset.call;
    const btns = document.querySelectorAll(`button[data-call="${CSS.escape(id)}"]`);
    btns.forEach((x) => (x.disabled = true));
    try { await api("/api/chat/decide", { method: "POST", body: JSON.stringify({ callId: id, allow: b.dataset.allow === "1" }) }); }
    catch (err) { btns.forEach((x) => (x.disabled = false)); showError(err.message); }
  });

  function setBusy(on) {
    busy = on;
    $("sendBtn").hidden = on;
    $("stopBtn").hidden = !on;
    $("text").disabled = on;
    $("model").disabled = on;
  }

  function handle(ev) {
    if (ev.kind === "hello") { if (ev.folder) { folder = ev.folder; refreshReport(); } setBusy(!!ev.busy); return; }
    if (ev.kind === "reset") { $("messages").innerHTML = WELCOME; loadSamples(); folder = null; clearResults(); agentEl = null; pending.clear(); renderDock(); stick = true; setBusy(false); return; }
    if (ev.kind === "user") {
      const files = ev.mapping ? Object.entries(ev.mapping).map(([n, r]) => `<span class="file">${esc(n)} → ${esc(r)}</span>`).join("") : ev.folder ? `<span class="file">${esc(ev.folder.replace(/^cases\//, ""))}</span>` : "";
      stick = true;
      addNode(`<div class="bubble">${esc(ev.text)}</div>${files ? `<div class="files">${files}</div>` : ""}`, "msg user");
      if (ev.folder) { folder = ev.folder; clearResults("The agent is reading the files…"); showFiles(); }
      newAgentBubble();
      return;
    }
    if (ev.kind === "session") { const a = $("sessionLink"); a.href = ev.url; a.hidden = false; addStep(`TrueForge session on ${ev.model}`); return; }
    if (ev.kind === "fallback") { addStep(`${ev.from} unavailable, switched to ${ev.to}`, "ask"); return; }
    if (ev.kind === "retry") { addStep(`Model busy, retrying (attempt ${ev.attempt})`, "ask"); return; }
    if (ev.kind === "thread") { addStep("Checker subagent started in its own thread", "ok", "subagent"); return; }
    if (ev.kind === "step") { if (ev.name === "release_payout" || ev.name === "send_dues_notices") return; addStep(LABELS[ev.name] ?? ev.name, ev.ok ? "ok" : "bad", ev.thread !== "main" ? "checker" : ""); return; }
    if (ev.kind === "report") { refreshReport(); return; }
    if (ev.kind === "approval") { approvalCard(ev); return; }
    if (ev.kind === "decided") {
      pending.delete(ev.callId);
      renderDock();
      const card = document.getElementById(`ap-${ev.callId}`);
      if (card) {
        card.classList.add("done");
        card.querySelector(".row").innerHTML = `<span class="chip ${ev.allow ? "valid" : "rej"}">${ev.allow ? "Approved" : "Denied"}</span>`;
        const dot = card.parentElement.querySelector(".dot");
        dot.className = `dot ${ev.allow ? "ok" : "bad"}`;
        dot.textContent = ev.allow ? "✓" : "!";
      }
      setTimeout(refreshReport, 800);
      return;
    }
    if (ev.kind === "text") { streamText += ev.delta; return; }
    if (ev.kind === "stopped") { addStep("Stopped by you", "bad"); return; }
    if (ev.kind === "answer") {
      if (!agentEl) newAgentBubble();
      agentEl.querySelector(".thinking")?.remove();
      const text = ev.output || streamText || (ev.status === "done" ? "" : `The run ended: ${ev.message ?? ev.status}`);
      agentEl.querySelector(".answer").innerHTML = md(text);
      const tokens = ev.metrics?.totalTokens;
      agentEl.querySelector(".metaline").innerHTML = `${ev.model ? `<span>${esc(ev.model)}</span>` : ""}${ev.seconds ? `<span>${ev.seconds.toFixed(1)} s</span>` : ""}${tokens ? `<span>${tokens.toLocaleString("en-IN")} tokens</span>` : ""}${ev.url ? `<a href="${esc(ev.url)}" target="_blank" rel="noopener noreferrer">TrueForge session</a>` : ""}`;
      if (ev.status !== "done") agentEl.querySelector(".bubble").insertAdjacentHTML("afterbegin", `<div class="note warn">${esc(ev.message ?? "The agent stopped.")}</div>`);
      agentEl.classList.add("final");
      agentEl.dataset.folder = ev.folder ?? folder ?? "";
      checkAmounts(agentEl);
      agentEl = null;
      if (pending.size) { pending.clear(); renderDock(); }
      setBusy(false);
      refreshReport();
      scrollChat();
    }
  }

  function connect() {
    es?.close();
    es = new EventSource(`/api/chat/events?token=${encodeURIComponent(TOKEN)}`);
    es.onmessage = (m) => { try { handle(JSON.parse(m.data)); } catch (e) { showError(e.message); } };
  }

  function renderAttached() {
    const items = pendingSample ? [`<span class="file">Sample: ${esc(pendingSample.label)}<button type="button" data-clear="sample" aria-label="Remove sample">×</button></span>`] : pendingFiles.map((f, i) => `<span class="file">${esc(f.name)}<button type="button" data-remove="${i}" aria-label="Remove ${esc(f.name)}">×</button></span>`);
    $("attached").innerHTML = items.join("");
  }
  $("attached").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.clear) pendingSample = null; else pendingFiles.splice(Number(b.dataset.remove), 1);
    renderAttached();
    renderLibrary();
  });

  async function addFiles(list) {
    showError("");
    for (const f of list) {
      if (pendingFiles.length >= 6) { showError("Attach at most 6 files."); break; }
      if (f.size > 512 * 1024) { showError(`${f.name} is larger than 512 KB.`); continue; }
      if (!/\.(csv|tsv|txt)$/i.test(f.name)) { showError(`${f.name}: please attach CSV files (export a spreadsheet as CSV).`); continue; }
      pendingFiles.push({ name: f.name, text: await f.text() });
    }
    pendingSample = null;
    renderAttached();
    renderLibrary();
  }
  $("fileInput").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
  const col = document.querySelector(".chatcol");
  let dragDepth = 0;
  col.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; $("dropzone").hidden = false; });
  col.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("dropzone").hidden = true; } });
  col.addEventListener("dragover", (e) => e.preventDefault());
  col.addEventListener("drop", (e) => { e.preventDefault(); dragDepth = 0; $("dropzone").hidden = true; addFiles([...e.dataTransfer.files]); });

  $("chips").addEventListener("click", (e) => { const b = e.target.closest("button[data-say]"); if (b) { $("text").value = b.dataset.say; $("text").focus(); } });
  const grow = () => { const t = $("text"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; };
  $("text").addEventListener("input", grow);
  $("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("form").requestSubmit(); } });

  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    showError("");
    const text = $("text").value.trim();
    const body = { text };
    if (pendingFiles.length) body.files = pendingFiles;
    else if (pendingSample) body.sample = pendingSample.folder;
    if (!body.files && !body.sample && !folder) { showError("Attach the three auction files or choose a sample first."); return; }
    if (!text && !body.files && !body.sample) { showError("Type a message."); return; }
    setBusy(true);
    try {
      await api("/api/chat/send", { method: "POST", body: JSON.stringify(body) });
      pendingFiles = []; pendingSample = null; renderAttached(); renderLibrary();
      $("text").value = ""; grow();
    } catch (err) { setBusy(false); showError(err.message); }
  });
  $("stopBtn").addEventListener("click", async () => { try { await api("/api/chat/stop", { method: "POST", body: "{}" }); } catch (e) { showError(e.message); } });
  $("newChat").addEventListener("click", async () => { try { await api("/api/chat/new", { method: "POST", body: JSON.stringify({ model: $("model").value || null }) }); } catch (e) { showError(e.message); } });
  $("model").addEventListener("change", async () => {
    try { await api("/api/chat/new", { method: "POST", body: JSON.stringify({ model: $("model").value }) }); addNode(`Model set to ${esc($("model").value)}. Other configured models stay as automatic fallbacks.`, "note"); }
    catch (e) { showError(e.message); }
  });

  async function loadModels() {
    try {
      const { available, selected } = await api("/api/models");
      $("model").innerHTML = available.length ? available.map((m) => `<option value="${esc(m)}" ${m === selected ? "selected" : ""}>${esc(m)}</option>`).join("") : `<option value="">No model configured</option>`;
    } catch { $("model").innerHTML = `<option value="">TrueForge offline</option>`; }
  }
  let library = [];
  const XP = { SETTLED: "settles", BLOCKED: "stops", NEEDS_DECISION: "asks foreman" };
  function renderLibrary() {
    const q = $("libFilter").value.trim().toLowerCase();
    const list = library.filter((s) => !q || `${s.label} ${s.note} ${s.category}`.toLowerCase().includes(q));
    const ORDER = ["Samples", "Settles normally", "Rejected bids and warnings", "Payout held", "Needs the foreman", "Stops safely"];
    const groups = [...new Set(list.map((s) => s.category))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    $("library").innerHTML = list.length ? groups.map((g) => `<div class="libgroup">${esc(g)}</div>` + list.filter((s) => s.category === g).map((s) => `<button type="button" class="libitem ${pendingSample?.folder === s.folder ? "on" : ""}" data-folder="${esc(s.folder)}" data-label="${esc(s.label)}" title="${esc(s.folder)}"><span class="lt"><span>${esc(s.label)}</span>${s.expect ? `<span class="xp ${esc(s.expect)}">${esc(XP[s.expect] ?? s.expect)}</span>` : ""}</span>${s.note ? `<span class="ln">${esc(s.note)}</span>` : ""}</button>`).join("")).join("") : '<p class="meta">No input matches.</p>';
  }
  $("libFilter").addEventListener("input", renderLibrary);
  async function loadSamples() {
    try {
      library = await api("/api/samples");
      const box = $("samples");
      if (box) box.innerHTML = library.filter((s) => s.category === "Samples").map((s) => `<button type="button" data-folder="${esc(s.folder)}" data-label="${esc(s.label)}">${esc(s.label)}</button>`).join("");
      renderLibrary();
    } catch { $("library").innerHTML = '<p class="meta">Could not load inputs.</p>'; }
  }
  async function health() {
    try {
      const h = await api("/api/health");
      const p = $("tfPill");
      p.className = `pill ${h.trueforge ? "on" : "off"}`;
      p.querySelector("span").textContent = h.trueforge ? "TrueForge online" : "TrueForge offline";
      if (h.session) { $("sessionLink").href = h.session; $("sessionLink").hidden = false; }
    } catch { $("tfPill").className = "pill off"; }
  }

  health();
  setInterval(health, 15000);
  loadModels();
  loadSamples();
  connect();
}
