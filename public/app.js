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
    list_inputs: ["Looking up the loaded inputs", ""],
    preview_csv: ["Previewing a file", ""],
    settle_auction: ["Settling the auction", "rules engine checks every bid and computes every figure"],
    create_sub_agent: ["Checker subagent reported back", "ran as its own thread inside the TrueForge session"],
    verify_settlement: ["Independent recomputation", "separate implementation, from the raw files"],
    get_dues: ["Reading members' dues", ""],
    release_payout: ["Payout to the winner", "waits for your approval"],
    send_dues_notices: ["Dues notices to members", "waits for your approval"],
  };
  const VERDICT = { VALID: ["valid", "valid"], SUPERSEDED: ["superseded", "sup"], INVALID_AMOUNT: ["invalid amount", "rej"], UNKNOWN_TICKET: ["unknown ticket", "rej"], PRIZED_SUBSCRIBER: ["already prized", "rej"], DEFAULTING_SUBSCRIBER: ["defaulter", "rej"], ABOVE_CAP: ["above cap", "rej"], BELOW_COMMISSION: ["below commission", "rej"] };

  let folder = "", runId = null, es = null, outputText = "";
  const open = new Map();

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
      $("srcTitle").textContent = `${file}, ${folder}`;
      const hits = new Set(rows.map(Number));
      const head = data[0] ?? [];
      $("srcTbl").innerHTML = `<thead><tr><th>Row</th>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${data.slice(1).map((r, i) => `<tr class="${hits.has(i + 2) ? "hit" : ""}" ${hits.has(i + 2) ? 'id="srcHit"' : ""}><td>${i + 2}</td>${head.map((_, j) => `<td>${esc(r[j] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody>`;
      if (hits.has(1)) $("srcTbl").querySelector("thead tr").classList.add("hit");
      $("sourceDlg").showModal();
      $("srcHit")?.scrollIntoView({ block: "center" });
    } catch (e) { alertRun(e.message); }
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("button.src, button.fig[data-file]");
    if (!b) return;
    const rows = (b.dataset.rows ?? b.dataset.row ?? "").split(",").filter(Boolean);
    openSource(b.dataset.file, rows);
  });
  $("srcClose").addEventListener("click", () => $("sourceDlg").close());

  const alertRun = (msg) => { $("runError").textContent = msg; };

  async function loadInputs(select) {
    const list = await api("/api/inputs");
    const groups = {};
    for (const x of list) (groups[x.group] ??= []).push(x.folder);
    $("folder").innerHTML = ["Samples", "Uploaded", "Test cases"].filter((g) => groups[g]).map((g) => `<optgroup label="${esc(g)}">${groups[g].map((f) => `<option value="${esc(f)}">${esc(f.replace(/^cases\/(uploads\/)?|^tests\/cases\//, ""))}</option>`).join("")}</optgroup>`).join("");
    if (select && list.some((x) => x.folder === select)) $("folder").value = select;
    pickFolder($("folder").value);
  }

  async function pickFolder(f) {
    folder = f;
    $("instruction").textContent = `Settle the auction in ${f}`;
    const files = ["group.csv", "members.csv", "bids.csv"];
    const counts = await Promise.all(files.map((x) => api(`/api/source?folder=${encodeURIComponent(f)}&file=${x}`).then((d) => Math.max(d.rows.length - 1, 0)).catch(() => "?")));
    $("fileSummary").innerHTML = files.map((x, i) => `<button type="button" class="src-file" data-file="${x}">${x} · ${counts[i]} rows</button>`).join("");
    clearReport();
  }
  $("fileSummary").addEventListener("click", (e) => { const b = e.target.closest("button[data-file]"); if (b) openSource(b.dataset.file, []); });
  $("folder").addEventListener("change", (e) => pickFolder(e.target.value));

  let picked = {};
  const guessRole = (name, text) => {
    const n = name.toLowerCase();
    if (n.includes("group") || n.includes("setting")) return "group.csv";
    if (n.includes("member") || n.includes("register")) return "members.csv";
    if (n.includes("bid") || n.includes("auction")) return "bids.csv";
    const head = text.split(/\r?\n/)[0].toLowerCase();
    if (head.includes("discount")) return "bids.csv";
    if (head.includes("status") || head.includes("arrear")) return "members.csv";
    return "group.csv";
  };
  async function takeFiles(list) {
    $("uploadError").textContent = "";
    for (const f of list) {
      if (f.size > 512 * 1024) { $("uploadError").textContent = `${f.name} is larger than 512 KB.`; continue; }
      const text = await f.text();
      picked[guessRole(f.name, text)] = { name: f.name, text };
    }
    $("picked").innerHTML = ["group.csv", "members.csv", "bids.csv"].map((r) => `<li><span>${r}</span><span class="meta">${picked[r] ? esc(picked[r].name) : "missing"}</span></li>`).join("");
    $("uploadBtn").disabled = !["group.csv", "members.csv", "bids.csv"].every((r) => picked[r]);
  }
  $("fileInput").addEventListener("change", (e) => takeFiles([...e.target.files]));
  const drop = $("drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); takeFiles([...e.dataTransfer.files]); });
  $("uploadBtn").addEventListener("click", async () => {
    try {
      const files = Object.fromEntries(Object.entries(picked).map(([k, v]) => [k, v.text]));
      const { folder: f } = await api("/api/upload", { method: "POST", body: JSON.stringify({ files, label: $("label").value }) });
      picked = {};
      $("picked").innerHTML = "";
      $("uploadBtn").disabled = true;
      $("uploadBox").open = false;
      await loadInputs(f);
    } catch (e) { $("uploadError").textContent = e.message; }
  });

  function clearReport() {
    $("banner").className = "banner idle";
    $("banner").innerHTML = `<div class="btitle">Ready to settle</div><div class="btext">${esc(folder)} is loaded. Press Run settlement to start the agent.</div>`;
    for (const id of ["figs", "checks"]) $(id).innerHTML = "";
    for (const id of ["bidsPanel", "warnPanel", "duesPanel", "summaryPanel"]) $(id).hidden = true;
  }

  function addStep(key, title, sub, state = "run", tag = "") {
    const empty = $("timeline").querySelector(".empty");
    if (empty) empty.remove();
    const li = document.createElement("li");
    li.innerHTML = `<span class="dot ${state}" aria-hidden="true">${state === "ok" ? "✓" : state === "bad" ? "!" : ""}</span><div><div class="tl-title">${esc(title)}${tag ? `<span class="tag">${esc(tag)}</span>` : ""}</div>${sub ? `<div class="tl-sub">${esc(sub)}</div>` : ""}</div>`;
    $("timeline").append(li);
    li.scrollIntoView({ block: "nearest" });
    if (key) open.set(key, li);
    return li;
  }

  function approvalCard(ev) {
    const empty = $("timeline").querySelector(".empty");
    if (empty) empty.remove();
    const li = document.createElement("li");
    li.innerHTML = `<span class="dot ask" aria-hidden="true">?</span><div class="approval" id="ap-${esc(ev.callId)}"><div class="q">Approval needed: ${esc(LABELS[ev.name]?.[0] ?? ev.name)}</div><div>${esc(ev.summary)}</div><div class="tl-sub">TrueForge tool approval for ${esc(ev.name)}. Nothing happens until you decide.</div><div class="row"><button class="btn approve" type="button" data-call="${esc(ev.callId)}" data-allow="1">Approve</button><button class="btn deny" type="button" data-call="${esc(ev.callId)}" data-allow="0">Deny</button></div></div>`;
    $("timeline").append(li);
    li.scrollIntoView({ block: "nearest" });
    li.querySelector(".approve").focus();
  }
  $("timeline").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-call]");
    if (!b) return;
    const card = b.closest(".approval");
    card.querySelectorAll("button").forEach((x) => (x.disabled = true));
    try { await api("/api/decide", { method: "POST", body: JSON.stringify({ run: runId, callId: b.dataset.call, allow: b.dataset.allow === "1" }) }); }
    catch (err) { card.querySelectorAll("button").forEach((x) => (x.disabled = false)); alertRun(err.message); }
  });

  async function refreshReport() {
    let r;
    try { r = await api(`/api/report?folder=${encodeURIComponent(folder)}`); } catch { return; }
    renderReport(r);
  }

  function renderReport(r) {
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
      const fig = (k, v, s, file, rows, cls = "") => `<button type="button" class="fig ${cls}" ${file ? `data-file="${esc(file)}" data-rows="${esc(rows)}"` : ""} title="${file ? "Show the source row" : ""}"><span class="k">${esc(k)}</span><span class="v">${v}</span><span class="s">${esc(s)}</span></button>`;
      const wRow = (r.winner.source.match(/row (\d+)/) ?? [])[1];
      const mRow = (r.winner.member_source.match(/row (\d+)/) ?? [])[1];
      const gRow = (k) => (g.sources[k].match(/row (\d+)/g) ?? []).map((x) => x.replace("row ", "")).join(",");
      $("figs").innerHTML = [
        fig("Gross chit amount", inr(f.gross_chit_amount), `${g.tickets} tickets × ${inr(g.instalment)}`, "group.csv", gRow("gross_chit_amount")),
        fig("Winning discount", inr(f.discount), r.winner.source, "bids.csv", wRow),
        fig("Net chit amount", inr(f.net_chit_amount), "gross minus discount", "bids.csv", wRow),
        fig(`Foreman's commission (${g.commission_pct}%)`, inr(f.commission), g.sources.commission, "group.csv", gRow("commission")),
        fig("Share of discount per ticket", inr(f.share_of_discount_per_ticket), `${f.recipients} tickets share ${inr(f.distributable_discount)}`, "group.csv", ""),
        fig("Total collections", inr(f.total_collections), "this month, all members", "members.csv", ""),
        fig(r.payout.status === "PAYABLE" ? "Payout to the winner" : "Payout on hold", inr(r.payout.amount), r.payout.mode.replaceAll("_", " ").toLowerCase(), "members.csv", mRow, r.payout.status === "PAYABLE" ? "hero" : "hold"),
      ].join("");
    } else $("figs").innerHTML = "";

    const checks = [];
    if (r.status === "SETTLED") {
      checks.push([r.figures.check_collections_minus_net_equals_commission_plus_residue, "Books balance", "collections − payout = commission + rounding"]);
      if (r.verification) checks.push([r.verification.agrees, r.verification.agrees ? "Independent check agrees" : "Independent check disagrees", r.verification.agrees ? "checker subagent recomputed every figure" : r.verification.problems.join("; ")]);
      else checks.push([null, "Independent check pending", "the checker subagent runs before any payout"]);
    }
    $("checks").innerHTML = checks.map(([ok, t, s]) => `<div class="check"><span class="dot ${ok === true ? "ok" : ok === false ? "bad" : ""}" aria-hidden="true">${ok === true ? "✓" : ok === false ? "!" : ""}</span><div><div class="tl-title">${esc(t)}</div><div class="tl-sub">${esc(s)}</div></div></div>`).join("") + actionChecks(r);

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
  }

  function actionChecks(r) {
    if (r.status !== "SETTLED") return "";
    const items = [];
    const tx = r.payout_tx;
    if (r.payout.status === "HOLD") items.push([null, "Payout held", "not paid; the winner must furnish security or consent"]);
    else items.push([tx ? true : null, tx ? `Paid ${tx.amount} to ticket ${tx.to_ticket}` : "Payout not made yet", tx ? `${tx.id}, mock bank` : "waits for approval"]);
    items.push([r.notices_sent ? true : null, r.notices_sent ? "Dues notices sent" : "Dues notices not sent yet", r.notices_sent ? "mock outbox, one per member" : "waits for approval"]);
    return items.map(([ok, t, s]) => `<div class="check"><span class="dot ${ok === true ? "ok" : ""}" aria-hidden="true">${ok === true ? "✓" : ""}</span><div><div class="tl-title">${esc(t)}</div><div class="tl-sub">${esc(s)}</div></div></div>`).join("");
  }

  const md = (src) => {
    const lines = esc(src).split(/\r?\n/);
    const out = [];
    let i = 0;
    const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
    while (i < lines.length) {
      const l = lines[i];
      if (/^\s*\|/.test(l) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
        const cells = (x) => x.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
        const head = cells(l);
        i += 2;
        const body = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(cells(lines[i++]));
        out.push(`<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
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

  function setRunning(on) {
    $("runBtn").disabled = on;
    $("folder").disabled = on;
    $("stopBtn").hidden = !on;
    $("runBtn").textContent = on ? "Running…" : "Run settlement";
  }

  $("runBtn").addEventListener("click", async () => {
    alertRun("");
    $("timeline").innerHTML = "";
    open.clear();
    outputText = "";
    clearReport();
    $("summaryPanel").hidden = true;
    try {
      const { run } = await api("/api/run", { method: "POST", body: JSON.stringify({ folder }) });
      runId = run;
      setRunning(true);
      listen(run);
    } catch (e) { alertRun(e.message); }
  });
  $("stopBtn").addEventListener("click", async () => { try { await api("/api/cancel", { method: "POST", body: "{}" }); } catch (e) { alertRun(e.message); } });

  function listen(run) {
    es?.close();
    es = new EventSource(`/api/events?run=${encodeURIComponent(run)}&token=${encodeURIComponent(TOKEN)}`);
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data);
      if (ev.kind === "start") addStep(null, "Instruction sent", ev.instruction, "ok");
      else if (ev.kind === "fallback") addStep(null, `Model unavailable, switching to ${ev.to}`, `${ev.from}: ${ev.reason}`, "ask");
      else if (ev.kind === "session") {
        addStep(null, "TrueForge session started", `model ${ev.model}`, "ok");
        const a = $("sessionLink");
        a.href = ev.url;
        a.hidden = false;
        $("modelPill").textContent = ev.model;
        $("modelPill").hidden = false;
      } else if (ev.kind === "retry") addStep(null, `Model busy, retrying (attempt ${ev.attempt})`, ev.reason, "ask");
      else if (ev.kind === "thread") addStep(null, "Checker subagent thread opened", "visible as its own thread in the TrueForge session", "ok", "subagent");
      else if (ev.kind === "step") {
        if (ev.name === "release_payout" || ev.name === "send_dues_notices") return;
        const [t, s] = LABELS[ev.name] ?? [ev.name, ""];
        addStep(null, t, s, ev.ok ? "ok" : "bad", ev.thread !== "main" ? "checker" : "");
      } else if (ev.kind === "report") refreshReport();
      else if (ev.kind === "approval") approvalCard(ev);
      else if (ev.kind === "decided") {
        const card = document.getElementById(`ap-${ev.callId}`);
        if (card) {
          card.classList.add("done");
          card.querySelector(".row").innerHTML = `<span class="chip ${ev.allow ? "valid" : "rej"}">${ev.allow ? "Approved" : "Denied"}</span>`;
          const dot = card.parentElement.querySelector(".dot");
          dot.className = `dot ${ev.allow ? "ok" : "bad"}`;
          dot.textContent = ev.allow ? "✓" : "!";
        }
        setTimeout(refreshReport, 800);
      } else if (ev.kind === "text") outputText += ev.delta;
      else if (ev.kind === "cancelled") addStep(null, "Stopped by the foreman", "the session was cancelled; nothing further runs", "bad");
      else if (ev.kind === "done") {
        const tokens = ev.metrics?.totalTokens;
        addStep(null, ev.status === "done" ? "Finished" : `Ended: ${ev.status}`, `${ev.seconds.toFixed(1)} s${tokens ? `, ${tokens.toLocaleString("en-IN")} tokens` : ""}${ev.message ? `, ${ev.message}` : ""}`, ev.status === "done" ? "ok" : "bad");
        $("runMeta").textContent = `${ev.seconds.toFixed(1)} s${tokens ? ` · ${tokens.toLocaleString("en-IN")} tokens` : ""}`;
        const text = ev.output || outputText;
        if (text) { $("summary").innerHTML = md(text); $("summaryPanel").hidden = false; }
        setRunning(false);
        es.close();
        refreshReport();
      }
    };
    es.onerror = () => { if (es.readyState === EventSource.CLOSED) setRunning(false); };
  }

  async function health() {
    try {
      const h = await api("/api/health");
      const p = $("tfPill");
      p.className = `pill ${h.trueforge ? "on" : "off"}`;
      p.querySelector("span").textContent = h.trueforge ? "TrueForge online" : "TrueForge offline";
    } catch { $("tfPill").className = "pill off"; }
  }

  health();
  setInterval(health, 15000);
  loadInputs().catch((e) => alertRun(e.message));
}
