// Supabase & Dreambase Sidebar UI controller (rAF dirty-bit updates).
const itemEl = document.querySelector('mardo-item[item^="sls-sidebar"]') ?? document.querySelector("mardo-item");
const connDot = document.getElementById("sb-dot");
const connBadge = document.getElementById("sb-conn-badge");
const toastEl = document.getElementById("sb-toast");

// Live Activity Console elements
const actBox = document.getElementById("sb-activity");
const actTitle = document.getElementById("sb-act-title");
const actTimer = document.getElementById("sb-act-timer");
const actCancelBtn = document.getElementById("sb-act-cancel");
const actDismissBtn = document.getElementById("sb-act-dismiss");
const actCmdText = document.getElementById("sb-cmd-text");
const actCopyCmdBtn = document.getElementById("sb-copy-cmd");
const actProgFill = document.getElementById("sb-prog-fill");
const actStatsLeft = document.getElementById("sb-act-stats-left");
const actStatsRight = document.getElementById("sb-act-stats-right");
const actSvcPills = document.getElementById("sb-svc-pills");
const actTerm = document.getElementById("sb-term");

const tabBtns = Array.from(document.querySelectorAll(".sb-tab"));
const panels = {
  supabase: document.getElementById("sb-panel-supabase"),
  checklist: document.getElementById("sb-panel-checklist"),
  report: document.getElementById("sb-panel-report"),
  feed: document.getElementById("sb-panel-feed"),
};

// Supabase tab elements
const connDetail = document.getElementById("sb-conn-detail");
const projectSel = document.getElementById("sb-project-select");
const reconnectBtn = document.getElementById("sb-reconnect-btn");
const serviceSel = document.getElementById("sb-service-select");
const sinceSel = document.getElementById("sb-since-select");
const pullBtn = document.getElementById("sb-pull-btn");
const burstBtn = document.getElementById("sb-burst-btn");
const archivesList = document.getElementById("sb-archives-list");
const telemetryList = document.getElementById("sb-telemetry-list");

// Dreambase Checklist tab elements
const auditBtn = document.getElementById("sb-audit-btn");
const scorePass = document.getElementById("sb-score-pass");
const scoreWarn = document.getElementById("sb-score-warn");
const scoreFail = document.getElementById("sb-score-fail");
const checklistList = document.getElementById("sb-checklist-list");

// Report tab elements
const reportTabBtn = document.getElementById("sb-tab-report");
const reportTitle = document.getElementById("sb-report-title");
const reportSev = document.getElementById("sb-report-sev");
const reportSummary = document.getElementById("sb-report-summary");
const exportMdBtn = document.getElementById("sb-export-md-btn");
const publishBtn = document.getElementById("sb-publish-btn");
const pinnedList = document.getElementById("sb-pinned-list");

// Incidents Feed tab elements
const refreshFeedBtn = document.getElementById("sb-refresh-feed-btn");
const feedList = document.getElementById("sb-feed-list");

const S = {
  tab: "supabase",
  data: null,
  dirty: true,
  raf: false,
  timerRaf: false,
  lastTermSig: "",
};

function tickLiveTimer() {
  S.timerRaf = false;
  const act = S.data && S.data.activity;
  if (!act || act.phase !== "running" || !act.startedAt) return;
  const sec = Math.max(0, (Date.now() - Number(act.startedAt)) / 1000);
  actTimer.textContent = sec < 10 ? `${sec.toFixed(1)}s` : `${sec.toFixed(0)}s`;
  S.timerRaf = true;
  requestAnimationFrame(tickLiveTimer);
}

function send(payload) {
  if (typeof mardo !== "undefined" && mardo.send && itemEl) {
    mardo.send({ id: itemEl.getAttribute("item"), data: payload });
  }
}

function schedule() {
  S.dirty = true;
  if (!S.raf) {
    S.raf = true;
    requestAnimationFrame(render);
  }
}

function formatBytes(b) {
  if (!Number.isFinite(b) || b <= 0) return "0 B";
  const u = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0, v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(i === 0 ? 0 : 1) + " " + u[i];
}

for (const btn of tabBtns) {
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    S.tab = btn.dataset.tab;
    if (S.tab === "feed") send({ type: "refreshFeed" });
    schedule();
  });
}

reconnectBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "reconnectSupabase" });
});

projectSel.addEventListener("change", () => {
  if (projectSel.value) send({ type: "selectProject", projectRef: projectSel.value });
});

pullBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({
    type: "pullRemoteLogs",
    service: serviceSel.value,
    since: sinceSel.value,
  });
});

burstBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "triggerBurst", scenario: "checkout-deadlock" });
});

archivesList.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-archive-path]");
  if (!btn) return;
  ev.preventDefault();
  send({ type: "openLocalLog", path: btn.dataset.archivePath, name: btn.dataset.archiveName || "" });
});

auditBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "runChecklistAudit" });
});

exportMdBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({
    type: "exportReport",
    title: reportTitle.value,
    severity: reportSev.value,
    summary: reportSummary.value,
  });
});

publishBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({
    type: "publishReport",
    title: reportTitle.value,
    severity: reportSev.value,
    summary: reportSummary.value,
  });
});

refreshFeedBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "refreshFeed" });
});

actCancelBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "cancelActivity" });
});

actDismissBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "dismissActivity" });
});

actCopyCmdBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  const cmd = S.data && S.data.activity && S.data.activity.command;
  if (cmd) send({ type: "copyRaw", text: cmd });
});

pinnedList.addEventListener("click", (ev) => {
  const rm = ev.target.closest("[data-unpin-offset]");
  if (rm) {
    ev.preventDefault();
    ev.stopPropagation();
    send({ type: "unpinOffset", offset: Number(rm.dataset.unpinOffset) });
    return;
  }
  const item = ev.target.closest("[data-jump-offset]");
  if (item) {
    ev.preventDefault();
    send({ type: "jumpWindow", offset: Number(item.dataset.jumpOffset) });
  }
});

feedList.addEventListener("click", (ev) => {
  const item = ev.target.closest("[data-report-index]");
  if (!item) return;
  ev.preventDefault();
  const idx = Number(item.dataset.reportIndex);
  const reports = (S.data && S.data.recentIncidents) || [];
  if (reports[idx]) {
    send({ type: "openIncidentMarkdown", report: reports[idx] });
  }
});

function render() {
  S.raf = false;
  if (!S.dirty) return;
  S.dirty = false;

  const d = S.data || {};
  const sb = d.supabase || {};

  // Tabs
  for (const btn of tabBtns) {
    btn.classList.toggle("active", btn.dataset.tab === S.tab);
  }
  for (const [k, el] of Object.entries(panels)) {
    el.classList.toggle("hidden", k !== S.tab);
  }

  // Header status
  if (sb.connected) {
    connDot.className = "sb-dot ok";
    connBadge.textContent = sb.projectRef || "Connected";
  } else if (sb.cliLoggedIn) {
    connDot.className = "sb-dot warn";
    connBadge.textContent = "CLI Ready";
  } else {
    connDot.className = "sb-dot";
    connBadge.textContent = "Local Mode";
  }

  // Floof Logic Live Activity Console
  const act = d.activity;
  if (act && act.phase && act.phase !== "idle") {
    actBox.className = `sb-activity ${act.phase}`;
    actTitle.textContent = act.title || "Running…";
    actCmdText.textContent = act.command || "";
    actCmdText.title = act.command || "";
    actCancelBtn.style.display = (act.phase === "running" && act.cancellable) ? "inline-block" : "none";
    actDismissBtn.style.display = act.phase === "running" ? "none" : "inline-block";

    if (act.phase === "running" && act.startedAt) {
      const sec = Math.max(0, (Date.now() - Number(act.startedAt)) / 1000);
      actTimer.textContent = sec < 10 ? `${sec.toFixed(1)}s` : `${sec.toFixed(0)}s`;
      if (!S.timerRaf) {
        S.timerRaf = true;
        requestAnimationFrame(tickLiveTimer);
      }
    } else if (typeof act.elapsedMs === "number") {
      actTimer.textContent = act.elapsedMs < 1000
        ? `${Math.round(act.elapsedMs)} ms`
        : `${(act.elapsedMs / 1000).toFixed(2)}s`;
    } else {
      actTimer.textContent = "";
    }

    const pct = Number(act.pct ?? -1);
    if (act.phase === "running" && pct < 0) {
      actProgFill.className = "sb-prog-fill indeterminate";
      actProgFill.style.width = "";
    } else {
      actProgFill.className = "sb-prog-fill";
      actProgFill.style.width = `${Math.max(0, Math.min(100, pct >= 0 ? pct : 100)).toFixed(0)}%`;
    }

    actStatsLeft.textContent = act.statsLeft || "";
    actStatsRight.textContent = act.statsRight || "";

    const svcCounts = act.serviceCounts && typeof act.serviceCounts === "object" ? act.serviceCounts : null;
    const svcEntries = svcCounts ? Object.entries(svcCounts) : [];
    if (svcEntries.length > 0) {
      actSvcPills.className = "sb-svc-pills";
      const sFrag = document.createDocumentFragment();
      for (const [k, v] of svcEntries) {
        const chip = document.createElement("span");
        chip.className = Number(v) > 0 ? "sb-svc-chip hit" : "sb-svc-chip";
        chip.textContent = `${k} ${v}`;
        sFrag.appendChild(chip);
      }
      actSvcPills.replaceChildren(sFrag);
    } else {
      actSvcPills.className = "sb-svc-pills hidden";
    }

    const lines = Array.isArray(act.lines) ? act.lines : [];
    const termSig = `${lines.length}:${lines[lines.length - 1]?.text || ""}`;
    if (termSig !== S.lastTermSig) {
      S.lastTermSig = termSig;
      const lFrag = document.createDocumentFragment();
      for (const ln of lines.slice(-18)) {
        const row = document.createElement("div");
        row.className = `sb-term-line ${ln.kind || ""}`;
        row.textContent = ln.text || "";
        row.title = ln.text || "";
        lFrag.appendChild(row);
      }
      actTerm.replaceChildren(lFrag);
      actTerm.scrollTop = actTerm.scrollHeight;
    }
  } else {
    actBox.className = "sb-activity hidden";
  }

  // Secondary toast (only if no activity console is open)
  if (d.toast && d.toast.text && (!act || act.phase === "idle")) {
    toastEl.textContent = d.toast.text;
    toastEl.className = d.toast.error ? "sb-toast error" : "sb-toast";
  } else {
    toastEl.className = "sb-toast hidden";
  }

  // Connection details
  if (sb.connected) {
    const authText = sb.authenticated ? `Auth: ${sb.authEmail}` : "Anon key active";
    connDetail.textContent = `${sb.supabaseUrl}\n${authText}${sb.detectedFrom ? " · via " + sb.detectedFrom : ""}`;
  } else if (sb.cliAvailable && !sb.cliLoggedIn) {
    connDetail.textContent = "Supabase CLI detected. Run `supabase login` in your terminal, then click Reconnect (or paste URL & key in Settings → Plugins).";
  } else {
    connDetail.textContent = "Local 50 GiB archive mode ready. Connect a hosted Supabase project in Settings or run `supabase login` to pull live logs & publish reports.";
  }

  // Project dropdown
  const projs = Array.isArray(sb.projects) ? sb.projects : [];
  const selFrag = document.createDocumentFragment();
  if (projs.length === 0) {
    const opt = document.createElement("option");
    opt.value = sb.projectRef || "";
    opt.textContent = sb.projectRef ? `${sb.projectRef} (linked)` : "No hosted projects detected yet";
    selFrag.appendChild(opt);
  } else {
    for (const p of projs) {
      const opt = document.createElement("option");
      opt.value = p.ref;
      opt.textContent = `${p.name} (${p.ref})`;
      if (p.ref === sb.projectRef) opt.selected = true;
      selFrag.appendChild(opt);
    }
  }
  projectSel.replaceChildren(selFrag);

  pullBtn.disabled = Boolean(d.busy);
  burstBtn.disabled = Boolean(d.busy) || !sb.connected;
  publishBtn.disabled = Boolean(d.busy) || !sb.connected;

  // Local Log Drain Archives (only buttons for archives actually found on disk)
  const archives = Array.isArray(d.localArchives) ? d.localArchives : [];
  const aFrag = document.createDocumentFragment();
  if (archives.length === 0) {
    const hint = document.createElement("div");
    hint.className = "sb-meta";
    hint.textContent = "Open any .ndjson, .jsonl, or .log file in Mardo (File → Open…) to launch the 120 Hz Structured Log Viewer, or set a log directory in Settings → Plugins.";
    aFrag.appendChild(hint);
  } else {
    for (const arch of archives) {
      const btn = document.createElement("button");
      btn.className = "sb-btn";
      btn.dataset.archivePath = arch.path;
      btn.dataset.archiveName = arch.name;
      btn.textContent = arch.label || `Open ${arch.name}`;
      aFrag.appendChild(btn);
    }
  }
  archivesList.replaceChildren(aFrag);

  // Live Telemetry list
  const tele = Array.isArray(d.recentTelemetry) ? d.recentTelemetry : [];
  const tFrag = document.createDocumentFragment();
  if (tele.length === 0) {
    const div = document.createElement("div");
    div.className = "sb-meta";
    div.textContent = sb.connected
      ? "Click 'Trigger Live Incident Burst' to fire real Postgres + RLS + Storage + Realtime events."
      : "Connect hosted project to see live Supabase telemetry.";
    tFrag.appendChild(div);
  } else {
    for (const t of tele.slice(0, 6)) {
      const item = document.createElement("div");
      item.className = "sb-ev-item";
      const top = document.createElement("div");
      top.className = "sb-ev-top";
      const left = document.createElement("span");
      left.textContent = `${t.service} · ${t.level}`;
      const right = document.createElement("span");
      right.textContent = `${t.latency_ms || 0}ms`;
      top.append(left, right);
      const msg = document.createElement("div");
      msg.className = "sb-ev-msg";
      msg.textContent = t.message || t.trace_id || "";
      item.append(top, msg);
      tFrag.appendChild(item);
    }
  }
  telemetryList.replaceChildren(tFrag);

  // Dreambase Checklist
  const checks = Array.isArray(d.checklist) ? d.checklist : [];
  let passN = 0, warnN = 0, failN = 0;
  for (const c of checks) {
    if (c.status === "pass") passN++;
    else if (c.status === "warn") warnN++;
    else if (c.status === "fail") failN++;
  }
  scorePass.textContent = String(passN);
  scoreWarn.textContent = String(warnN);
  scoreFail.textContent = String(failN);

  const cFrag = document.createDocumentFragment();
  // Sort failing & warning items to the top so issues jump out immediately
  const rank = { fail: 0, warn: 1, pass: 2, info: 3 };
  const sortedChecks = [...checks].sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.id - b.id);
  for (const c of sortedChecks) {
    const box = document.createElement("div");
    box.className = "sb-check-item";
    const top = document.createElement("div");
    top.className = "sb-check-top";
    const pill = document.createElement("span");
    pill.className = `sb-pill ${c.status}`;
    pill.textContent = c.status;
    const ttl = document.createElement("span");
    ttl.textContent = `#${c.id} ${c.title}`;
    top.append(pill, ttl);
    const ev = document.createElement("div");
    ev.className = "sb-meta";
    ev.textContent = `${c.pillar} · ${c.evidence}`;
    box.append(top, ev);
    cFrag.appendChild(box);
  }
  checklistList.replaceChildren(cFrag);

  // Pinned Evidence & Report
  const pinned = Array.isArray(d.pinned) ? d.pinned : [];
  reportTabBtn.textContent = pinned.length > 0 ? `Report (${pinned.length})` : "Report";
  const pFrag = document.createDocumentFragment();
  if (pinned.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sb-meta";
    empty.textContent = "Pin any log lines in the Structured Log Viewer to include them in your Markdown Incident Report.";
    pFrag.appendChild(empty);
  } else {
    for (const ev of pinned) {
      const box = document.createElement("div");
      box.className = "sb-ev-item";
      box.dataset.jumpOffset = String(ev.offset);
      const top = document.createElement("div");
      top.className = "sb-ev-top";
      const lbl = document.createElement("span");
      lbl.textContent = `${ev.tsShort} · ${ev.service} ${ev.level} @${formatBytes(ev.offset)}`;
      const rm = document.createElement("button");
      rm.className = "sb-btn";
      rm.style.padding = "1px 6px";
      rm.style.fontSize = "10px";
      rm.dataset.unpinOffset = String(ev.offset);
      rm.textContent = "×";
      top.append(lbl, rm);
      const msg = document.createElement("div");
      msg.className = "sb-ev-msg";
      msg.textContent = ev.message || "";
      box.append(top, msg);
      pFrag.appendChild(box);
    }
  }
  pinnedList.replaceChildren(pFrag);

  // Live Incidents Feed
  const inc = Array.isArray(d.recentIncidents) ? d.recentIncidents : [];
  const fFrag = document.createDocumentFragment();
  if (inc.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sb-meta";
    empty.textContent = sb.connected
      ? "No published reports yet. Pin evidence and click 'Publish to Supabase'!"
      : "Connect hosted Supabase to view & open shared incident reports.";
    fFrag.appendChild(empty);
  } else {
    inc.forEach((rep, idx) => {
      const box = document.createElement("div");
      box.className = "sb-ev-item";
      box.dataset.reportIndex = String(idx);
      const top = document.createElement("div");
      top.className = "sb-ev-top";
      const pill = document.createElement("span");
      pill.className = `sb-pill ${rep.severity === "P1" ? "fail" : "warn"}`;
      pill.textContent = rep.severity || "P1";
      const meta = document.createElement("span");
      meta.textContent = `${rep.evidence_count || 0} ev · ${formatBytes(Number(rep.source_bytes || 0))}`;
      top.append(pill, meta);
      const ttl = document.createElement("div");
      ttl.style.fontSize = "12px";
      ttl.style.fontWeight = "650";
      ttl.textContent = rep.title || "Incident Report";
      const sub = document.createElement("div");
      sub.className = "sb-meta";
      sub.textContent = `${rep.source_file || ""} · Click to open Markdown in Mardo`;
      box.append(top, ttl, sub);
      fFrag.appendChild(box);
    });
  }
  feedList.replaceChildren(fFrag);
}

if (itemEl) {
  itemEl.addEventListener("mardodata", (ev) => {
    S.data = (ev && ev.detail) || itemEl.data;
    schedule();
  });
  if (itemEl.data) {
    S.data = itemEl.data;
    schedule();
  }
}
schedule();
