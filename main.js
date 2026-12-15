// SupaDreambase — 120 Hz structured multi-GiB log viewer, sub-100ms sparse-index search, Supabase CLI/API connector, and Dreambase 17-Point Launch Checklist.
// Combines:
//  1. 120 Hz Structured Log Viewer (`kind: "layout"`) over multi-GiB NDJSON/.log files
//  2. Reuse of Mardo's existing `mardo-super-search` C11 sparse index (zero duplicate search engine!)
//  3. Automatic Supabase CLI/API connector, Dreambase 17-Point Launch Checklist, and live
//     Markdown Incident Report export & publishing (Database + Auth + Storage + Edge Functions + Realtime).

import { isLogPath, parseLogLine, parseStructuredQuery, formatBytes } from "./log_parser.js";
import { evaluateChecklist, buildMarkdownIncidentReport } from "./dreambase_checklist.js";
import { createSupabaseClient } from "./supabase_client.js";

const VIEWER_HTML = `<link rel="stylesheet" href="plugin:viewer.css">
<div class="sls-root" tabindex="-1">
  <div class="sls-topbar">
    <div class="sls-file-group">
      <span class="sls-dot"></span>
      <span class="sls-filename" id="sls-filename">Supabase Log Studio</span>
      <span class="sls-size-pill" id="sls-size-pill">Ready</span>
      <span class="sls-index-pill" id="sls-index-pill"></span>
    </div>
    <div class="sls-actions">
      <div class="sls-seg" role="group" aria-label="View mode">
        <button class="sls-seg-btn active" data-mode="Structured">Structured</button>
        <button class="sls-seg-btn" data-mode="Split">Split</button>
        <button class="sls-seg-btn" data-mode="Raw">Raw</button>
      </div>
      <button class="sls-btn primary" id="sls-export-btn">Export MD</button>
    </div>
  </div>

  <div class="sls-query-wrap">
    <div class="sls-search-row">
      <input class="sls-input" id="sls-input" type="text" placeholder="Filter or search 50 GiB… e.g. level:error stream:postgres deadlock_tx_749281_orders_lock" spellcheck="false" autocomplete="off">
      <button class="sls-btn active" id="sls-case" title="Match Case">Aa</button>
      <button class="sls-btn" id="sls-clear" title="Clear filters">Clear</button>
    </div>
    <div class="sls-chips-row">
      <div class="sls-chip-group">
        <button class="sls-chip active" data-level="">All</button>
        <button class="sls-chip level-error" data-level="error">ERROR</button>
        <button class="sls-chip level-warn" data-level="warn">WARN</button>
        <button class="sls-chip" data-level="info">INFO</button>
      </div>
      <div class="sls-chip-group">
        <button class="sls-chip active" data-stream="">All Services</button>
        <button class="sls-chip" data-stream="postgres">Postgres</button>
        <button class="sls-chip" data-stream="auth">Auth</button>
        <button class="sls-chip" data-stream="edge">Edge</button>
        <button class="sls-chip" data-stream="functions">Functions</button>
        <button class="sls-chip" data-stream="storage">Storage</button>
        <button class="sls-chip" data-stream="realtime">Realtime</button>
      </div>
      <div class="sls-chip-group" id="sls-needles" style="display:none">
        <button class="sls-chip needle" data-needle="deadlock_tx_749281_orders_lock">Deadlock @18.5G</button>
        <button class="sls-chip needle" data-needle="rls_policy_denied_org_99148203">RLS Denied @31G</button>
        <button class="sls-chip needle" data-needle="corrupt_etag_bucket_invoices_88412">Storage ETag @43G</button>
        <button class="sls-chip needle" data-needle="sb_near_eof_webhook_timeout_9998">Near-EOF 504 @50G</button>
        <button class="sls-chip needle" data-needle="incident_cluster_2026_omega">5-Hit Cluster</button>
      </div>
    </div>
    <div class="sls-metrics-row">
      <span id="sls-metrics-left"></span>
      <span id="sls-metrics-right"></span>
    </div>
    <div class="sls-progress-track" id="sls-progress-wrap" style="display:none">
      <div class="sls-progress-fill" id="sls-progress-fill"></div>
    </div>
  </div>

  <div class="sls-timeline-wrap">
    <div class="sls-timeline-header">
      <span id="sls-timeline-label">Scrub timeline…</span>
      <div class="sls-timeline-nav">
        <button class="sls-mini-btn" id="sls-prev-win">◀ Prev Window</button>
        <button class="sls-mini-btn" id="sls-next-win">Next Window ▶</button>
      </div>
    </div>
    <div class="sls-timeline-bars" id="sls-timeline-bars">
      <div class="sls-tneedle" id="sls-tneedle"></div>
    </div>
  </div>

  <div class="sls-body">
    <div class="sls-viewport" id="sls-viewport">
      <div class="sls-empty" id="sls-empty"></div>
      <div class="sls-spacer" id="sls-spacer"></div>
    </div>
    <div class="sls-inspector hidden" id="sls-inspector">
      <div class="sls-insp-head">
        <span id="sls-insp-title">Event Inspector</span>
        <button class="sls-mini-btn" id="sls-insp-close">✕</button>
      </div>
      <div class="sls-insp-body">
        <div class="sls-insp-actions">
          <button class="sls-btn primary" id="sls-insp-pin">Pin Evidence</button>
          <button class="sls-btn" id="sls-insp-nearby">Nearby Events</button>
          <button class="sls-btn" id="sls-insp-raw">Jump Raw</button>
          <button class="sls-btn" id="sls-insp-copy">Copy JSON</button>
        </div>
        <div>
          <div class="sls-insp-section-title">Message</div>
          <div class="sls-insp-msg" id="sls-insp-msg"></div>
          <div style="font-size:10.5px;color:var(--mardo-muted);margin-top:4px" id="sls-insp-meta"></div>
        </div>
        <div>
          <div class="sls-insp-section-title">Related Event Navigation (50 GiB Search)</div>
          <div class="sls-corr-list" id="sls-insp-corr"></div>
        </div>
        <div>
          <div class="sls-insp-section-title">Structured Metadata</div>
          <pre class="sls-json-pre" id="sls-insp-json"></pre>
        </div>
      </div>
    </div>
  </div>

  <div class="sls-load-more hidden" id="sls-load-more">
    <button class="sls-btn" id="sls-load-more-btn">Scan Next Chunk in File →</button>
  </div>
</div>
<script type="module" src="plugin:viewer.js"></script>`;

const SIDEBAR_HTML = `<link rel="stylesheet" href="plugin:sidebar.css">
<div class="sb-root" tabindex="-1">
  <div class="sb-head">
    <div class="sb-brand">
      <span class="sb-dot" id="sb-dot"></span>
      <span>Supabase + Dreambase</span>
    </div>
    <span class="sb-pill info" id="sb-conn-badge">Local</span>
  </div>

  <div class="sb-tabs">
    <button class="sb-tab active" data-tab="supabase">Supabase</button>
    <button class="sb-tab" data-tab="checklist">Dreambase</button>
    <button class="sb-tab" data-tab="report" id="sb-tab-report">Report</button>
    <button class="sb-tab" data-tab="feed">Feed</button>
  </div>

  <div class="sb-body">
    <div class="sb-activity hidden" id="sb-activity">
      <div class="sb-act-head">
        <div class="sb-act-title-wrap">
          <span class="sb-pulse"></span>
          <span class="sb-act-title" id="sb-act-title">Running…</span>
        </div>
        <div class="sb-act-right">
          <span class="sb-act-timer" id="sb-act-timer">0.0s</span>
          <button class="sb-act-mini danger" id="sb-act-cancel" style="display:none">Cancel</button>
          <button class="sb-act-mini" id="sb-act-dismiss" style="display:none">Hide</button>
        </div>
      </div>
      <div class="sb-cmd-bar">
        <span class="sb-cmd-prompt">$</span>
        <span class="sb-cmd-text" id="sb-cmd-text"></span>
        <button class="sb-act-mini" id="sb-copy-cmd" title="Copy exact command">Copy</button>
      </div>
      <div class="sb-prog-track"><div class="sb-prog-fill" id="sb-prog-fill"></div></div>
      <div class="sb-act-stats">
        <span id="sb-act-stats-left"></span>
        <span id="sb-act-stats-right"></span>
      </div>
      <div class="sb-svc-pills hidden" id="sb-svc-pills"></div>
      <div class="sb-term" id="sb-term"></div>
    </div>

    <div class="sb-toast hidden" id="sb-toast"></div>

    <div class="sb-panel" id="sb-panel-supabase">
      <div class="sb-card">
        <div class="sb-card-title">
          <span>Project Connection</span>
          <button class="sb-btn" id="sb-reconnect-btn" style="padding:2px 7px;font-size:10px">Reconnect</button>
        </div>
        <select class="sb-select" id="sb-project-select"></select>
        <div class="sb-meta sb-mono" id="sb-conn-detail" style="white-space:pre-line"></div>
      </div>

      <div class="sb-card">
        <div class="sb-card-title"><span>Pull Remote Logs (CLI NDJSON)</span></div>
        <div class="sb-row">
          <select class="sb-select" id="sb-service-select">
            <option value="all" selected>All Services</option>
            <option value="functions">Functions</option>
            <option value="postgres">Postgres</option>
            <option value="auth">Auth</option>
            <option value="edge">Edge / API</option>
            <option value="storage">Storage</option>
            <option value="realtime">Realtime</option>
          </select>
          <select class="sb-select" id="sb-since-select" style="width:92px">
            <option value="15m">15m</option>
            <option value="1h" selected>1h</option>
            <option value="6h">6h</option>
            <option value="24h">24h</option>
          </select>
        </div>
        <button class="sb-btn primary" id="sb-pull-btn">Pull Live Logs &amp; Open in Mardo</button>
        <button class="sb-btn warn" id="sb-burst-btn">Trigger Live Incident Burst (Edge Fn)</button>
      </div>

      <div class="sb-card">
        <div class="sb-card-title"><span>Local Log Drain Archives</span></div>
        <div id="sb-archives-list" style="display:flex;flex-direction:column;gap:5px"></div>
      </div>

      <div class="sb-card">
        <div class="sb-card-title"><span>Live Telemetry (Supabase DB)</span></div>
        <div id="sb-telemetry-list" style="display:flex;flex-direction:column;gap:5px"></div>
      </div>
    </div>

    <div class="sb-panel hidden" id="sb-panel-checklist">
      <div class="sb-card">
        <div class="sb-card-title">
          <span>Dreambase 17-Point Checklist</span>
        </div>
        <div class="sb-score-row">
          <div class="sb-score-box"><div class="sb-score-num" style="color:var(--sb-ok)" id="sb-score-pass">0</div><div class="sb-score-lbl">Pass</div></div>
          <div class="sb-score-box"><div class="sb-score-num" style="color:var(--sb-warn)" id="sb-score-warn">0</div><div class="sb-score-lbl">Warn</div></div>
          <div class="sb-score-box"><div class="sb-score-num" style="color:var(--sb-err)" id="sb-score-fail">0</div><div class="sb-score-lbl">Fail</div></div>
        </div>
        <button class="sb-btn primary" id="sb-audit-btn">Run Live DB + Log Audit</button>
        <div class="sb-meta">Correlates open log evidence + Postgres catalog RPC with dreambase.com/supabase-launch-checklist.</div>
      </div>
      <div id="sb-checklist-list" style="display:flex;flex-direction:column;gap:6px"></div>
    </div>

    <div class="sb-panel hidden" id="sb-panel-report">
      <div class="sb-card">
        <div class="sb-card-title"><span>Markdown Incident Report</span></div>
        <input class="sb-input" id="sb-report-title" type="text" placeholder="Incident title (e.g. Postgres Deadlock on Orders)">
        <select class="sb-select" id="sb-report-sev">
          <option value="P1">P1 — Production Incident</option>
          <option value="P2">P2 — Elevated Warning</option>
          <option value="P3">P3 — Advisory</option>
        </select>
        <textarea class="sb-textarea" id="sb-report-summary" placeholder="Short summary of root cause &amp; blast radius…"></textarea>
        <button class="sb-btn primary" id="sb-export-md-btn">Export Markdown in Mardo</button>
        <button class="sb-btn" id="sb-publish-btn">Publish to Supabase (DB + Storage + Realtime)</button>
      </div>

      <div class="sb-card">
        <div class="sb-card-title"><span>Pinned Evidence</span></div>
        <div id="sb-pinned-list" style="display:flex;flex-direction:column;gap:6px"></div>
      </div>
    </div>

    <div class="sb-panel hidden" id="sb-panel-feed">
      <div class="sb-card">
        <div class="sb-card-title">
          <span>Shared Incident Reports</span>
          <button class="sb-btn" id="sb-refresh-feed-btn" style="padding:2px 7px;font-size:10px">Refresh</button>
        </div>
        <div class="sb-meta">Live reports stored in Supabase Postgres &amp; Storage. Click any report to open its Markdown in Mardo.</div>
      </div>
      <div id="sb-feed-list" style="display:flex;flex-direction:column;gap:6px"></div>
    </div>
  </div>
</div>
<script type="module" src="plugin:sidebar.js"></script>`;

const SLICE_READER_PROGRAM = "plugin:bin/slice-reader";
const SUPER_SEARCH_PROGRAM = "plugin:bin/mardo-super-search";
const MAX_REVEAL_BYTES_LENGTH = 4096;

export function onLoad({ mardo, settings }) {
  const sbClient = createSupabaseClient({ mardo, settings });

  const state = {
    homeDir: "",
    supabasePath: "",
    localArchives: [],
    sidebarOpenByWin: new Map(), // winId -> boolean
    viewModeByWin: new Map(),    // winId -> "Structured" | "Split" | "Raw"
    activeWindow: null,
    activeEditor: null,
    filePath: null,
    fileName: "",
    fileBytes: 0,
    estimatedLines: 0,
    mode: "window", // "window" | "search"
    anchorOffset: 0,
    windowStart: 0,
    windowEnd: 0,
    hasPrev: false,
    hasNext: false,
    timelineBuckets: [],
    timelineElapsedMs: 0,
    windowEvents: [],
    searchEvents: [],
    rawQuery: "",
    filterLevel: "",
    filterStream: "",
    caseSensitive: true,
    searching: false,
    hasMore: false,
    nextOffset: 0,
    statusBanner: "",
    metricsSummary: "",
    // Existing mardo-super-search process state
    indexPhase: "idle", // idle | indexing | ready | unavailable
    indexPctDone: 0,
    gibPerSec: 0,
    indexCached: false,
    indexBytes: 0,
    indexSizePct: 0,
    minQueryLen: 10,
    // Streams
    sliceStream: null,
    sliceStreamId: null,
    sliceStdout: "",
    searchStream: null,
    searchStreamId: null,
    searchStdout: "",
    pullStream: null,
    pullStreamId: null,
    pullCtx: null,
    streamSeq: 0,
    reqSeq: 0,
    lastSearchReqId: 0,
    pendingSearchExpand: new Map(), // reqId -> { parsedFilter, method, elapsedMs, candidateBlocks, totalBlocks }
    pendingIndexedQuery: null,
    // Pinned evidence + Supabase/Dreambase state
    pinned: [],
    checklist: evaluateChecklist({ events: [], pinned: [], dbDiag: null, connected: false }),
    recentIncidents: [],
    recentTelemetry: [],
    supabase: sbClient.snapshot(),
    busy: false,
    toast: null,
    skipNextRender: false,
    lastProgressRenderAt: 0,
    activity: {
      phase: "idle", // idle | running | done | error
      title: "",
      command: "",
      startedAt: 0,
      elapsedMs: null,
      pct: -1,
      cancellable: false,
      statsLeft: "",
      statsRight: "",
      serviceCounts: null,
      lines: [],
    },
  };

  function baseName(p) {
    if (!p) return "";
    const i = p.lastIndexOf("/");
    return i >= 0 ? p.slice(i + 1) : p;
  }

  function dirName(p) {
    if (!p) return "/";
    const i = p.lastIndexOf("/");
    return i > 0 ? p.slice(0, i) : "/";
  }

  function defaultMode() {
    if (settings.autoOpenStructured === false) return "Raw";
    return settings.defaultViewMode || "Structured";
  }

  function shouldAutoOpenSidebar() {
    return settings.autoOpenSidebar !== false;
  }

  function defaultOutputDir() {
    const configured = String(settings.defaultLogDir || "").trim();
    if (configured) return configured;
    if (state.filePath) return dirName(state.filePath);
    if (state.homeDir) return `${state.homeDir}/Downloads`;
    return "/tmp";
  }

  async function writeTextFile(outPath, content) {
    return await mardo.exec({
      mode: "run",
      program: "/bin/sh",
      args: ["-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "_", outPath],
      cwd: "/",
      timeoutMs: 10000,
      stdin: content,
    });
  }

  function sidebarPlace() {
    return settings.sidebarSide === "Left" ? "left" : "right";
  }

  function showToast(text, error = false) {
    state.toast = text ? { text, error } : null;
  }

  function startActivity({ title, command, pct = -1, cancellable = false, statsLeft = "", statsRight = "", serviceCounts = null }) {
    state.activity = {
      phase: "running",
      title,
      command: command || "",
      startedAt: Date.now(),
      elapsedMs: null,
      pct,
      cancellable,
      statsLeft,
      statsRight,
      serviceCounts,
      lines: command ? [{ kind: "cmd", text: `$ ${command}` }] : [],
    };
  }

  function pushActivityLine(text, kind = "") {
    if (!text) return;
    const clean = String(text).replace(/\s+/g, " ").trim();
    if (!clean) return;
    state.activity.lines.push({ kind, text: clean.slice(0, 220) });
    if (state.activity.lines.length > 40) {
      state.activity.lines.splice(0, state.activity.lines.length - 40);
    }
  }

  function finishActivity({ ok = true, title, statsLeft, statsRight, line, lineKind }) {
    const elapsed = state.activity.startedAt ? (Date.now() - state.activity.startedAt) : 0;
    state.activity.phase = ok ? "done" : "error";
    state.activity.elapsedMs = elapsed;
    state.activity.pct = 100;
    state.activity.cancellable = false;
    if (title) state.activity.title = title;
    if (statsLeft !== undefined) state.activity.statsLeft = statsLeft;
    if (statsRight !== undefined) state.activity.statsRight = statsRight;
    if (line) pushActivityLine(line, lineKind || (ok ? "ok" : "error"));
  }

  function killPullStream() {
    if (state.pullStream) {
      try { state.pullStream.kill(); } catch (_) {}
      state.pullStream = null;
    }
    state.pullStreamId = null;
    state.pullCtx = null;
  }

  async function startStreamingLogPull({ service = "all", since = "1h", limit = 250, winId }) {
    if (!state.supabase.cliAvailable || !state.supabasePath) {
      startActivity({ title: "Supabase CLI Missing", command: "supabase --version" });
      finishActivity({ ok: false, statsLeft: "Install supabase CLI", line: "supabase binary not found on PATH." });
      return;
    }
    if (!state.supabase.cliLoggedIn) {
      startActivity({ title: "Login Required", command: "supabase login" });
      finishActivity({ ok: false, statsLeft: "CLI not authenticated", line: "Run `supabase login` in your terminal, then click Reconnect." });
      return;
    }
    if (!state.supabase.projectRef) {
      startActivity({ title: "No Project Selected", command: "supabase projects list --output-format json" });
      finishActivity({ ok: false, statsLeft: "Select a project", line: "Pick a hosted project in the dropdown first." });
      return;
    }

    killPullStream();
    const ref = state.supabase.projectRef;
    const services = service === "all"
      ? ["postgres", "edge", "auth", "functions", "storage", "realtime"]
      : [service];

    const args = ["logs", `--remote=${ref}`];
    for (const s of services) args.push("--service", s);
    args.push("--since", since, "--limit", String(limit), "--output-format", "stream-json");

    const cmdDisplay = `supabase ${args.join(" ")}`;
    const serviceCounts = {};
    for (const s of services) serviceCounts[s] = 0;

    const targetDir = defaultOutputDir();
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const outPath = `${targetDir.replace(/\/$/, "")}/supabase-${ref}-${service}-${stamp}.ndjson`;

    state.busy = true;
    startActivity({
      title: `Streaming ${service === "all" ? "All Services" : service} (${since})`,
      command: cmdDisplay,
      pct: 10,
      cancellable: true,
      statsLeft: "Connecting to Logflare…",
      statsRight: "0 records · 0 B",
      serviceCounts,
    });

    const pullId = "sls-pull-" + (++state.streamSeq);
    state.pullStreamId = pullId;
    state.pullCtx = {
      id: pullId,
      ref,
      service,
      since,
      limit,
      targetDir,
      outPath,
      winId,
      stdoutBuf: "",
      stderrBuf: "",
      records: [],
      bytes: 0,
      cancelled: false,
    };

    const stream = await mardo.exec({
      mode: "stream",
      id: pullId,
      program: state.supabasePath,
      args,
      cwd: "/",
    });
    if (!stream) {
      state.busy = false;
      state.pullStreamId = null;
      state.pullCtx = null;
      finishActivity({ ok: false, title: "Failed to spawn supabase CLI", line: `Unable to execute ${state.supabasePath}` });
      return;
    }
    if (state.pullStreamId !== pullId) {
      try { stream.kill(); } catch (_) {}
      return;
    }
    state.pullStream = stream;
  }

  function handlePullChunk(streamName, text) {
    const ctx = state.pullCtx;
    if (!ctx) return;

    if (streamName === "stderr") {
      ctx.stderrBuf += text;
      let nl;
      while ((nl = ctx.stderrBuf.indexOf("\n")) >= 0) {
        const line = ctx.stderrBuf.slice(0, nl).trim();
        ctx.stderrBuf = ctx.stderrBuf.slice(nl + 1);
        if (!line) continue;
        if (line.includes("Target:")) {
          state.activity.pct = Math.max(state.activity.pct, 20);
          state.activity.statsLeft = "Connected · querying logs…";
        } else if (line.includes("Loading page")) {
          state.activity.pct = Math.max(state.activity.pct, 32);
          state.activity.statsLeft = line;
        }
        pushActivityLine(line, line.toLowerCase().includes("error") ? "error" : "");
      }
      return;
    }

    ctx.stdoutBuf += text;
    let nl;
    while ((nl = ctx.stdoutBuf.indexOf("\n")) >= 0) {
      const raw = ctx.stdoutBuf.slice(0, nl).trim();
      ctx.stdoutBuf = ctx.stdoutBuf.slice(nl + 1);
      if (!raw.startsWith("{")) continue;

      let outLine = raw;
      let svcKey = ctx.service === "all" ? "postgres" : ctx.service;
      let preview = "";
      let isErr = false;

      try {
        const obj = JSON.parse(raw);
        if (obj.type === "log-entry" && obj.data) {
          const d = obj.data;
          svcKey = String(obj.service || d.service || svcKey).toLowerCase();
          const msgRaw = String(d.event_message || obj.line || "").replace(/\s+/g, " ").trim();
          const lv = String(d.level || d.severity_text || "INFO").toUpperCase();
          isErr = lv.includes("ERR") || lv.includes("FATAL") || obj.stream === "stderr";
          preview = `[${svcKey}] ${lv} ${msgRaw.slice(0, 90)}`;
          outLine = JSON.stringify({
            id: d.id || undefined,
            timestamp: d.timestamp || obj.timestamp || d.ts_ms,
            stream: d.source || `${svcKey}_logs`,
            level: d.level || d.severity_text || undefined,
            event_message: d.event_message || obj.line || "",
            metadata: [d.log_attributes || d],
          });
        } else {
          if (!obj.stream) obj.stream = `${svcKey}_logs`;
          outLine = JSON.stringify(obj);
          preview = `[${svcKey}] ${String(obj.event_message || "").slice(0, 90)}`;
        }
      } catch (_) {}

      ctx.records.push(outLine);
      ctx.bytes += outLine.length + 1;

      if (state.activity.serviceCounts) {
        const normKey = svcKey === "api" ? "edge" : svcKey;
        if (normKey in state.activity.serviceCounts) {
          state.activity.serviceCounts[normKey]++;
        } else {
          state.activity.serviceCounts[normKey] = 1;
        }
      }

      const ratio = Math.min(1, ctx.records.length / Math.max(10, ctx.limit));
      state.activity.pct = Math.max(state.activity.pct, 35 + Math.round(ratio * 55));
      state.activity.statsLeft = "Streaming NDJSON…";
      state.activity.statsRight = `${ctx.records.length} records · ${formatBytes(ctx.bytes)}`;

      // Sample every line for the first 10, then every 5th line to keep micro-terminal readable
      if (preview && (ctx.records.length <= 10 || ctx.records.length % 5 === 0 || isErr)) {
        pushActivityLine(preview, isErr ? "error" : "ok");
      }
    }
  }

  async function finalizePullStream(code) {
    const ctx = state.pullCtx;
    state.pullStream = null;
    state.pullStreamId = null;
    state.pullCtx = null;
    state.busy = false;
    if (!ctx) return;

    if (ctx.cancelled) {
      finishActivity({
        ok: false,
        title: "Log Pull Cancelled",
        statsLeft: `Stopped at ${ctx.records.length} records`,
        statsRight: formatBytes(ctx.bytes),
        line: "Stream terminated by user.",
        lineKind: "warn",
      });
      return;
    }

    if (ctx.records.length === 0) {
      finishActivity({
        ok: false,
        title: code === 0 ? `No ${ctx.service} logs in last ${ctx.since}` : `CLI exited (${code})`,
        statsLeft: "0 records returned",
        statsRight: "0 B",
        line: "Try 'Trigger Live Incident Burst' first or widen time window to 24h.",
        lineKind: "warn",
      });
      return;
    }

    state.activity.pct = 94;
    state.activity.statsLeft = "Writing local .ndjson…";
    const payload = ctx.records.join("\n") + "\n";
    const wr = await writeTextFile(ctx.outPath, payload);
    if (!wr || wr.code !== 0) {
      finishActivity({ ok: false, title: "Write Failed", line: `Could not write ${ctx.outPath}` });
      return;
    }

    pushActivityLine(`Wrote ${ctx.records.length} records (${formatBytes(ctx.bytes)}) → ${baseName(ctx.outPath)}`, "ok");
    const opened = await openAnyFileInMardo(ctx.outPath, ctx.winId);
    finishActivity({
      ok: true,
      title: `Pulled ${ctx.records.length} Live Logs`,
      statsLeft: opened ? `Opened ${baseName(ctx.outPath)}` : `Saved ${baseName(ctx.outPath)}`,
      statsRight: `${ctx.records.length} records · ${formatBytes(ctx.bytes)}`,
      line: opened ? "Opened in Mardo Structured Log Studio ✓" : "Saved to disk ✓",
      lineKind: "ok",
    });
  }

  function editorForWindow(winId) {
    if (!winId) return null;
    const app = mardo.appInfo();
    let fallback = null;
    let preferred = null;
    for (const edId of app.editors) {
      const info = mardo.editorInfo({ editor: edId });
      if (!info || info.window !== winId) continue;
      if (info.focused) return info;
      if (info.id === state.activeEditor) preferred = info;
      if (!fallback) fallback = info;
    }
    return preferred || fallback;
  }

  function currentTargetEditor(preferredWindow) {
    if (preferredWindow) {
      return editorForWindow(preferredWindow);
    }
    const app = mardo.appInfo();
    let best = null;
    for (const edId of app.editors) {
      const info = mardo.editorInfo({ editor: edId });
      if (!info) continue;
      if (info.focused) return info;
      if (!best) best = info;
    }
    return best;
  }

  async function resolvePaths() {
    const app = mardo.appInfo();
    const dirs = [];
    const configuredDir = String(settings.defaultLogDir || "").trim();
    if (configuredDir) dirs.push(configuredDir);
    if (state.filePath) dirs.push(dirName(state.filePath));
    for (const p of app.projects || []) {
      if (p) dirs.push(p);
    }
    const uniqueDirs = Array.from(new Set(dirs));

    const probe = await mardo.exec({
      mode: "run",
      program: "/bin/sh",
      args: [
        "-c",
        `echo "HOME=\${HOME:-}";
         echo "SUPA=$(PATH=/opt/homebrew/bin:/usr/local/bin:$PATH command -v supabase || true)";
         for d in "$@"; do
           [ -d "$d" ] || continue
           for f in "$d"/*.ndjson "$d"/*.jsonl; do
             [ -f "$f" ] || continue
             sz=$(stat -f %z "$f" 2>/dev/null || printf 0)
             printf 'ARCH=%s\t%s\n' "$sz" "$f"
           done
         done | head -n 6`,
        "_",
        ...uniqueDirs,
      ],
      cwd: "/",
      timeoutMs: 4000,
    });
    const archives = [];
    const seenArch = new Set();
    if (probe && probe.code === 0 && probe.stdout) {
      for (const line of probe.stdout.split(/\r?\n/)) {
        if (line.startsWith("HOME=")) {
          state.homeDir = line.slice(5).trim();
        } else if (line.startsWith("SUPA=")) {
          state.supabasePath = line.slice(5).trim();
        } else if (line.startsWith("ARCH=")) {
          const rest = line.slice(5);
          const tab = rest.indexOf("\t");
          if (tab > 0) {
            const bytes = Number(rest.slice(0, tab)) || 0;
            const path = rest.slice(tab + 1).trim();
            if (path && !seenArch.has(path)) {
              seenArch.add(path);
              const name = baseName(path);
              archives.push({
                path,
                name,
                bytes,
                label: `${name} (${formatBytes(bytes)})`,
              });
            }
          }
        }
      }
    }
    state.localArchives = archives;
  }

  function killStreams() {
    if (state.sliceStream) {
      try { state.sliceStream.kill(); } catch (_) {}
      state.sliceStream = null;
      state.sliceStreamId = null;
      state.sliceStdout = "";
    }
    if (state.searchStream) {
      try { state.searchStream.kill(); } catch (_) {}
      state.searchStream = null;
      state.searchStreamId = null;
      state.searchStdout = "";
    }
  }

  function recomputeChecklist() {
    const sample = state.mode === "search" ? state.searchEvents : state.windowEvents;
    state.checklist = evaluateChecklist({
      events: sample,
      pinned: state.pinned,
      dbDiag: state.supabase.dbDiagnostics,
      connected: state.supabase.connected,
    });
  }

  async function startLogWorkersFor(info, forceReindex = false) {
    killStreams();
    if (!info || !info.path || !isLogPath(info.path)) {
      state.filePath = null;
      state.fileName = "";
      state.fileBytes = 0;
      state.windowEvents = [];
      state.searchEvents = [];
      state.timelineBuckets = [];
      state.indexPhase = "idle";
      return;
    }

    state.activeEditor = info.id;
    state.activeWindow = info.window;
    state.filePath = info.path;
    state.fileName = baseName(info.path);
    state.fileBytes = 0;
    state.mode = "window";
    state.windowEvents = [];
    state.searchEvents = [];
    state.rawQuery = "";
    state.filterLevel = "";
    state.filterStream = "";
    state.searching = false;
    state.hasMore = false;
    state.statusBanner = "Opening structured log window…";
    state.metricsSummary = "";
    state.indexPhase = "idle";

    // Launch bundled byte-slice reader (80 structured lines + 64-bucket timeline in <60ms)
    // and signed/notarized `mardo-super-search` C11 binary in parallel so neither blocks the other.
    const sliceId = "sls-slice-" + (++state.streamSeq);
    const ssId = "sls-ss-" + (++state.streamSeq);
    state.sliceStreamId = sliceId;
    state.sliceStdout = "";
    state.searchStreamId = ssId;
    state.searchStdout = "";
    state.indexPhase = "indexing";
    const ssArgs = [
      "serve",
      "--file", info.path,
      "--index-dir", "auto",
      "--algo", "min-bloom",
      "--threads", "4",
    ];
    if (forceReindex) ssArgs.push("--force");

    const cwd = dirName(info.path);
    const [sliceRes, ssRes] = await Promise.all([
      mardo.exec({
        mode: "stream",
        id: sliceId,
        program: SLICE_READER_PROGRAM,
        args: [info.path],
        cwd,
      }).catch((err) => ({ __err: err })),
      mardo.exec({
        mode: "stream",
        id: ssId,
        program: SUPER_SEARCH_PROGRAM,
        args: ssArgs,
        cwd,
      }).catch(() => false),
    ]);

    const sliceStream = sliceRes && !sliceRes.__err ? sliceRes : false;
    if (sliceRes && sliceRes.__err && state.sliceStreamId === sliceId) {
      state.statusBanner = `Structured reader failed: ${(sliceRes.__err && sliceRes.__err.message) || sliceRes.__err}`;
    }
    if (sliceStream && state.sliceStreamId === sliceId) {
      state.sliceStream = sliceStream;
    } else if (sliceStream) {
      try { sliceStream.kill(); } catch (_) {}
    } else if (state.sliceStreamId === sliceId && (!sliceRes || !sliceRes.__err)) {
      state.statusBanner = "Unable to launch bundled slice-reader helper";
    }

    const ssStream = ssRes || false;
    if (ssStream && state.searchStreamId === ssId) {
      state.searchStream = ssStream;
    } else if (ssStream) {
      try { ssStream.kill(); } catch (_) {}
    } else if (state.searchStreamId === ssId) {
      state.indexPhase = "unavailable";
    }
  }

  async function writeSlice(obj) {
    if (!state.sliceStream) return;
    try {
      await state.sliceStream.write({ text: JSON.stringify(obj) + "\n" });
    } catch (_) {}
  }

  async function writeSearch(obj) {
    if (!state.searchStream) return;
    try {
      await state.searchStream.write({ text: JSON.stringify(obj) + "\n" });
    } catch (_) {}
  }

  async function requestWindowAt(offset, linesBefore = 12, linesAfter = 78) {
    state.mode = "window";
    state.searching = false;
    const reqId = ++state.reqSeq;
    await writeSlice({
      cmd: "window",
      id: reqId,
      offset: Math.max(0, Math.floor(Number(offset) || 0)),
      linesBefore,
      linesAfter,
    });
  }

  async function runStructuredSearch(startOffset = 0, append = false) {
    const parsed = parseStructuredQuery(state.rawQuery, state.filterLevel, state.filterStream);
    const hasAnything = Boolean(parsed.query || parsed.level || parsed.stream || parsed.status);

    if (!hasAnything) {
      state.mode = "window";
      state.searching = false;
      state.hasMore = false;
      state.metricsSummary = "";
      state.statusBanner = `Browsing @${formatBytes(state.anchorOffset)}`;
      return;
    }

    state.mode = "search";
    state.searching = true;
    if (!append) state.searchEvents = [];
    const reqId = ++state.reqSeq;
    state.lastSearchReqId = reqId;

    const minQ = state.minQueryLen || 10;
    const canUseSuperSearch =
      Boolean(state.searchStream) &&
      startOffset === 0 &&
      parsed.query.length >= minQ &&
      state.caseSensitive;

    if (canUseSuperSearch) {
      if (state.indexPhase !== "ready") {
        state.pendingIndexedQuery = { reqId, parsed };
        state.statusBanner = `Waiting for 50 GiB index (${state.indexPctDone.toFixed(1)}%) to search "${parsed.query}"…`;
        return;
      }
      state.pendingIndexedQuery = null;
      state.pendingSearchExpand.set(reqId, { parsed });
      state.statusBanner = `Searching 50 GiB min-bloom index for "${parsed.query}"…`;
      await writeSearch({
        cmd: "search",
        id: reqId,
        query: parsed.query,
        maxResults: (parsed.level || parsed.stream || parsed.status) ? 400 : 160,
        caseSensitive: true,
      });
      return;
    }

    // Fast chunked stream-filter (e.g. `level:error`, `stream:postgres`, `status:504`, or short text)
    state.statusBanner = `Filtering ${state.fileName} from @${formatBytes(startOffset)}…`;
    await writeSlice({
      cmd: "filter",
      id: reqId,
      level: parsed.level,
      stream: parsed.stream,
      status: parsed.status,
      query: parsed.query,
      caseSensitive: state.caseSensitive,
      maxResults: 120,
      startOffset,
    });
  }

  function handleSliceLine(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch (_) { return; }

    if (msg.type === "error") {
      state.searching = false;
      state.statusBanner = msg.message || "Log reader error";
      showToast(msg.message || "Log reader error", true);
    } else if (msg.type === "opened") {
      state.fileBytes = Number(msg.fileBytes || state.fileBytes);
    } else if (msg.type === "window") {
      state.fileBytes = Number(msg.fileBytes || state.fileBytes);
      state.anchorOffset = Number(msg.anchorOffset || 0);
      state.windowStart = Number(msg.windowStart || 0);
      state.windowEnd = Number(msg.windowEnd || 0);
      state.hasPrev = Boolean(msg.hasPrev);
      state.hasNext = Boolean(msg.hasNext);
      state.windowEvents = (msg.lines || []).map((l) => parseLogLine(l.raw, Number(l.offset || 0), Number(l.length || 0)));
      state.statusBanner = `Window @${formatBytes(state.anchorOffset)} (${state.windowEvents.length} lines)`;
      state.metricsSummary = `${Number(msg.elapsedMs || 0).toFixed(2)} ms · direct byte slice`;
      recomputeChecklist();
    } else if (msg.type === "timeline") {
      state.fileBytes = Number(msg.fileBytes || state.fileBytes);
      state.estimatedLines = Number(msg.estimatedLines || 0);
      state.timelineBuckets = Array.isArray(msg.buckets) ? msg.buckets : [];
      state.timelineElapsedMs = Number(msg.elapsedMs || 0);
    } else if (msg.type === "filterResults") {
      if (msg.id && msg.id < state.lastSearchReqId) return;
      state.searching = false;
      const incoming = (msg.hits || []).map((h) => parseLogLine(h.raw, Number(h.lineOffset ?? h.offset ?? 0), Number(h.lineLength ?? h.length ?? 0)));
      state.searchEvents = msg.nextOffset > 0 && state.searchEvents.length > 0 && incoming.length > 0 && incoming[0].offset > state.searchEvents[state.searchEvents.length - 1].offset
        ? [...state.searchEvents, ...incoming]
        : incoming;
      state.hasMore = Boolean(msg.hasMore);
      state.nextOffset = Number(msg.nextOffset || 0);
      state.statusBanner = `${state.searchEvents.length}${state.hasMore ? "+" : ""} matching event${state.searchEvents.length === 1 ? "" : "s"}`;
      state.metricsSummary = `${Number(msg.elapsedMs || 0).toFixed(2)} ms · scanned ${formatBytes(msg.bytesVerified || 0)}`;
      recomputeChecklist();
    } else if (msg.type === "expandedLines") {
      const meta = state.pendingSearchExpand.get(msg.id);
      state.pendingSearchExpand.delete(msg.id);
      if (msg.id && msg.id < state.lastSearchReqId) return;
      state.searching = false;
      state.searchEvents = (msg.lines || []).map((l) => parseLogLine(l.raw, Number(l.lineOffset ?? l.offset ?? 0), Number(l.lineLength ?? l.length ?? 0)));
      state.hasMore = false;
      const pruned = meta && meta.totalBlocks > 0
        ? `${(100 * (1 - (meta.candidateBlocks || 0) / meta.totalBlocks)).toFixed(2)}% pruned`
        : "indexed";
      state.statusBanner = `${state.searchEvents.length} exact hit${state.searchEvents.length === 1 ? "" : "s"} across ${formatBytes(state.fileBytes)}`;
      state.metricsSummary = `${Number(meta?.elapsedMs || 0).toFixed(2)} ms · ${pruned} · mardo-super-search`;
      recomputeChecklist();
    }
  }

  function handleSuperSearchLine(line) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return "ignore";
    let msg;
    try { msg = JSON.parse(trimmed); } catch (_) { return "ignore"; }

    if (msg.type === "progress") {
      state.indexPhase = "indexing";
      state.indexPctDone = Number(msg.pct || 0);
      state.gibPerSec = Number(msg.gibPerSec || 0);
      return "progress";
    } else if (msg.type === "ready") {
      state.indexPhase = "ready";
      state.indexPctDone = 100;
      state.indexCached = Boolean(msg.cached);
      if (Number(msg.fileBytes || 0) > 0) state.fileBytes = Number(msg.fileBytes);
      state.indexBytes = Number(msg.indexBytes || 0);
      state.indexSizePct = Number(msg.indexPct || 0);
      state.minQueryLen = Number(msg.minQueryLen || 10);
      if (state.pendingIndexedQuery) {
        const pq = state.pendingIndexedQuery;
        state.pendingIndexedQuery = null;
        state.pendingSearchExpand.set(pq.reqId, { parsed: pq.parsed });
        void writeSearch({
          cmd: "search",
          id: pq.reqId,
          query: pq.parsed.query,
          maxResults: 200,
          caseSensitive: true,
        });
      }
    } else if (msg.type === "results") {
      const reqId = Number(msg.id || 0);
      if (reqId && reqId < state.lastSearchReqId) return;
      const entry = state.pendingSearchExpand.get(reqId) || { parsed: {} };
      entry.elapsedMs = Number(msg.elapsedMs || 0);
      entry.candidateBlocks = Number(msg.candidateBlocks || 0);
      entry.totalBlocks = Number(msg.totalBlocks || 0);
      state.pendingSearchExpand.set(reqId, entry);

      const hits = Array.isArray(msg.hits) ? msg.hits : [];
      if (hits.length === 0) {
        state.pendingSearchExpand.delete(reqId);
        state.searching = false;
        state.searchEvents = [];
        const pruned = entry.totalBlocks > 0
          ? `${(100 * (1 - entry.candidateBlocks / entry.totalBlocks)).toFixed(2)}% pruned`
          : "indexed";
        state.statusBanner = `0 matches across ${formatBytes(state.fileBytes)}`;
        state.metricsSummary = `${entry.elapsedMs.toFixed(2)} ms · ${pruned} · mardo-super-search`;
        return;
      }

      // Expand byte offsets returned by mardo-super-search into full NDJSON lines in <1ms!
      void writeSlice({
        cmd: "expand",
        id: reqId,
        offsets: hits.map((h) => ({ offset: h.offset, length: h.length, lineOffset: h.lineOffset })),
        level: entry.parsed?.level || "",
        stream: entry.parsed?.stream || "",
        status: entry.parsed?.status || "",
      });
    } else if (msg.type === "error") {
      state.indexPhase = "unavailable";
      state.searching = false;
      state.statusBanner = msg.message || "Index engine unavailable (falling back to slice mode)";
    }
  }

  function syncActiveEditor(preferredWindow) {
    const info = currentTargetEditor(preferredWindow);
    if (!info) return;

    if (info.path && isLogPath(info.path)) {
      state.activeEditor = info.id;
      state.activeWindow = info.window;
      if (info.window && !state.sidebarOpenByWin.has(info.window)) {
        state.sidebarOpenByWin.set(info.window, shouldAutoOpenSidebar());
      }
      if (info.window && !state.viewModeByWin.has(info.window)) {
        state.viewModeByWin.set(info.window, defaultMode());
      }
      if (info.path !== state.filePath) {
        void startLogWorkersFor(info, false);
        void resolvePaths();
      }
    }
  }

  function togglePin(evObj) {
    if (!evObj) return;
    const idx = state.pinned.findIndex((p) => p.offset === evObj.offset);
    if (idx >= 0) state.pinned.splice(idx, 1);
    else state.pinned.push(evObj);
    recomputeChecklist();
  }

  async function openAnyFileInMardo(fullPath, winId) {
    const root = dirName(fullPath);
    const name = baseName(fullPath);
    try {
      const app = mardo.appInfo();
      if (Array.isArray(app.projects) && app.projects.includes(root)) {
        const edId = await mardo.openFile({ root, path: name, window: winId || "new", focus: true });
        if (edId) return true;
      }
    } catch (_) {}
    // Fallback for files outside active project roots: open directly in Mardo.app via macOS `open`
    const res = await mardo.exec({
      mode: "run",
      program: "/usr/bin/open",
      args: ["-a", "Mardo", fullPath],
      cwd: "/",
      timeoutMs: 8000,
    });
    return Boolean(res && res.code === 0);
  }

  async function openMarkdownDocument(markdown, suggestedName) {
    // Try writing into active folder / default log dir if available so user gets a real .md file
    const outDir = defaultOutputDir();
    const safeName = suggestedName || `incident-report-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.md`;
    const fullPath = `${outDir.replace(/\/$/, "")}/${safeName}`;

    const wr = await writeTextFile(fullPath, markdown);
    if (wr && wr.code === 0) {
      const opened = await openAnyFileInMardo(fullPath, "new");
      if (opened) return { ok: true, path: fullPath };
    }

    // Fallback: open untitled Mardo document and insert Markdown
    const edId = await mardo.openUntitled({ window: "new" });
    if (edId) {
      const ed = mardo.editor({ editor: edId });
      if (ed) {
        try { ed.edit({ range: [0, 0], text: markdown }); } catch (_) {}
      }
      return { ok: true, path: "Untitled.md" };
    }
    return { ok: false };
  }

  async function handleExportMarkdown(opts = {}) {
    const md = buildMarkdownIncidentReport({
      title: opts.title,
      summary: opts.summary,
      fileName: state.fileName,
      filePath: state.filePath,
      fileBytes: state.fileBytes,
      projectRef: state.supabase.projectRef,
      supabaseUrl: state.supabase.supabaseUrl,
      pinnedEvents: state.pinned,
      checklistResults: state.checklist,
      searchMetrics: state.metricsSummary,
    });
    const res = await openMarkdownDocument(md);
    if (res.ok) {
      showToast(`Exported Markdown report → ${baseName(res.path)}`, false);
    } else {
      showToast("Failed to open exported Markdown report.", true);
    }
    return md;
  }

  async function handlePublishToSupabase(opts = {}) {
    state.busy = true;
    const ref = state.supabase.projectRef || "supabase";
    startActivity({
      title: "Publishing Incident Report",
      command: `POST https://${ref}.supabase.co/rest/v1/incident_reports + Storage`,
      pct: -1,
      statsLeft: "Uploading .md + .ndjson + DB insert…",
      statsRight: `${state.pinned.length} pinned`,
    });
    const md = buildMarkdownIncidentReport({
      title: opts.title,
      summary: opts.summary,
      fileName: state.fileName,
      filePath: state.filePath,
      fileBytes: state.fileBytes,
      projectRef: state.supabase.projectRef,
      supabaseUrl: state.supabase.supabaseUrl,
      pinnedEvents: state.pinned,
      checklistResults: state.checklist,
      searchMetrics: state.metricsSummary,
    });
    const passN = state.checklist.filter((c) => c.status === "pass").length;
    const score = Math.round((passN / Math.max(1, state.checklist.length)) * 100);
    const pub = await sbClient.publishIncidentReport({
      title: opts.title || `Incident Report — ${state.fileName || "Production Logs"}`,
      summary: opts.summary || "",
      severity: opts.severity || "P1",
      fileName: state.fileName,
      fileBytes: state.fileBytes,
      searchMetrics: state.metricsSummary,
      markdown: md,
      pinnedEvents: state.pinned,
      checklistScore: score,
    });
    state.busy = false;
    if (pub.ok) {
      state.recentIncidents = await sbClient.fetchRecentIncidents();
      finishActivity({
        ok: true,
        title: "Published to Supabase",
        statsLeft: `Report ${String(pub.report?.id || "").slice(0, 8)} live`,
        statsRight: `${formatBytes(md.length)} MD`,
        line: `Stored in Postgres + Storage bucket incident-artifacts + Realtime ✓`,
      });
    } else {
      finishActivity({
        ok: false,
        title: "Publish Failed",
        statsLeft: "Check Auth / RLS",
        line: pub.error || "Publish failed",
      });
    }
  }

  async function refreshSupabaseAll() {
    const hints = [];
    const configuredDir = String(settings.defaultLogDir || "").trim();
    if (configuredDir) hints.push(configuredDir);
    if (state.filePath) hints.push(dirName(state.filePath));
    const app = mardo.appInfo();
    for (const p of app.projects || []) hints.push(p);
    state.supabase = await sbClient.detectConnection(hints);
    if (state.supabase.connected) {
      const [inc, tele] = await Promise.all([
        sbClient.fetchRecentIncidents(),
        sbClient.fetchRecentTelemetry(),
      ]);
      state.recentIncidents = inc;
      state.recentTelemetry = tele;
    }
    recomputeChecklist();
  }

  return {
    on: {
      ready() {
        state.skipNextRender = false;
        // Immediately attach to any open log file so local viewing & 50 GiB search never wait
        // on Supabase CLI/network discovery.
        syncActiveEditor(null);
        void (async () => {
          await resolvePaths();
          await refreshSupabaseAll();
        })();
      },
      editorLoaded({ window }) {
        state.skipNextRender = false;
        syncActiveEditor(window);
      },
      editorChanged({ window }) {
        state.skipNextRender = false;
        syncActiveEditor(window);
      },
      editorClosed({ editor, window }) {
        state.skipNextRender = false;
        if (editor === state.activeEditor) {
          killStreams();
          state.activeEditor = null;
          state.filePath = null;
          syncActiveEditor(window);
        }
      },
      windowClosed({ window }) {
        state.skipNextRender = false;
        state.sidebarOpenByWin.delete(window);
        state.viewModeByWin.delete(window);
        if (window === state.activeWindow) {
          killStreams();
          state.activeWindow = null;
          state.activeEditor = null;
          state.filePath = null;
        }
      },
      focusRequested({ editor, window }) {
        state.skipNextRender = false;
        const winId = window || (editor ? (mardo.editorInfo({ editor }) || {}).window : null);
        if (!winId) return;
        const mode = state.viewModeByWin.get(winId) || defaultMode();
        if (mode === "Structured") {
          state.viewModeByWin.set(winId, "Split");
        }
      },
      async settings() {
        state.skipNextRender = false;
        await resolvePaths();
        await refreshSupabaseAll();
      },
      async command({ command, window }) {
        state.skipNextRender = false;
        const info = currentTargetEditor(window);
        const winId = window || (info && info.window);
        if (!winId) return;

        if (command === "toggle-viewer") {
          const cur = state.viewModeByWin.get(winId) || defaultMode();
          state.viewModeByWin.set(winId, cur === "Raw" ? "Structured" : "Raw");
          if (info && info.path && isLogPath(info.path) && !state.sliceStream) {
            await startLogWorkersFor(info, false);
          }
        } else if (command === "toggle-split") {
          const cur = state.viewModeByWin.get(winId) || defaultMode();
          state.viewModeByWin.set(winId, cur === "Split" ? "Structured" : "Split");
        } else if (command === "toggle-sidebar") {
          const isLogWin = Boolean(info && info.path && isLogPath(info.path));
          const cur = state.sidebarOpenByWin.has(winId)
            ? Boolean(state.sidebarOpenByWin.get(winId))
            : (isLogWin && shouldAutoOpenSidebar());
          state.sidebarOpenByWin.set(winId, !cur);
        } else if (command === "export-report") {
          await handleExportMarkdown({});
        } else if (command === "pull-logs") {
          state.sidebarOpenByWin.set(winId, true);
          await startStreamingLogPull({ service: "all", since: "1h", winId });
        } else if (command === "run-checklist") {
          state.sidebarOpenByWin.set(winId, true);
          startActivity({
            title: "Dreambase Launch Checklist Audit",
            command: `POST /rest/v1/rpc/get_launch_checklist_diagnostics + /functions/v1/incident-triage`,
            pct: -1,
            statsLeft: "Auditing Postgres catalog & logs…",
          });
          const diag = await sbClient.runLiveDiagnostics(state.pinned);
          state.supabase = sbClient.snapshot();
          recomputeChecklist();
          finishActivity({
            ok: diag.ok || !state.supabase.connected,
            title: "Dreambase Audit Complete",
            statsLeft: diag.ok ? `Score ${diag.triage?.score ?? 100}%` : "Local log correlation",
            line: diag.ok ? `Postgres ${diag.dbDiagnostics?.postgres_version || ""} · ${diag.dbDiagnostics?.total_public_tables ?? 0} tables audited ✓` : (diag.error || "Audit finished locally"),
          });
        } else if (command === "reindex") {
          if (info && info.path && isLogPath(info.path)) {
            await startLogWorkersFor(info, true);
          }
        }
      },
      click({ data }) {
        state.skipNextRender = false;
        if (!data || !data.window) return;
        if (data.action === "open-sidebar") {
          state.sidebarOpenByWin.set(data.window, true);
        } else if (data.action === "open-structured") {
          state.viewModeByWin.set(data.window, "Structured");
          syncActiveEditor(data.window);
        }
      },
      async message({ window, data }) {
        state.skipNextRender = false;
        if (!data || typeof data !== "object") return;
        const winId = window || state.activeWindow;

        if (data.type === "setViewMode" && winId) {
          state.viewModeByWin.set(winId, data.mode);
        } else if (data.type === "query") {
          state.rawQuery = String(data.rawQuery || "");
          state.caseSensitive = data.caseSensitive !== false;
          if (data.clearQuickFilters) {
            state.filterLevel = "";
            state.filterStream = "";
          }
          await runStructuredSearch(0, false);
        } else if (data.type === "setLevel") {
          state.filterLevel = String(data.level || "");
          await runStructuredSearch(0, false);
        } else if (data.type === "setStream") {
          state.filterStream = String(data.stream || "");
          await runStructuredSearch(0, false);
        } else if (data.type === "clearFilters") {
          state.rawQuery = "";
          state.filterLevel = "";
          state.filterStream = "";
          state.mode = "window";
          state.searching = false;
          state.hasMore = false;
          await requestWindowAt(state.anchorOffset, 12, 78);
        } else if (data.type === "loadMore") {
          if (state.hasMore) await runStructuredSearch(state.nextOffset, true);
        } else if (data.type === "scrubFraction") {
          const frac = Math.max(0, Math.min(0.9995, Number(data.fraction || 0)));
          const off = Math.floor(frac * state.fileBytes);
          await requestWindowAt(off, 12, 78);
        } else if (data.type === "stepWindow") {
          if (data.dir < 0 && state.hasPrev) {
            await requestWindowAt(Math.max(0, state.windowStart - 32768), 0, 85);
          } else if (data.dir > 0 && state.hasNext) {
            await requestWindowAt(state.windowEnd, 0, 85);
          }
        } else if (data.type === "jumpWindow") {
          await requestWindowAt(Number(data.offset || 0), 15, 70);
        } else if (data.type === "jumpRaw") {
          const off = Math.max(0, Math.floor(Number(data.offset || 0)));
          const len = Math.min(MAX_REVEAL_BYTES_LENGTH, Math.max(0, Math.floor(Number(data.length || 0))));
          if (winId) state.viewModeByWin.set(winId, "Split");
          const targetInfo = winId ? editorForWindow(winId) : null;
          const edId = (targetInfo && targetInfo.id) || state.activeEditor;
          if (edId) {
            const ed = mardo.editor({ editor: edId });
            if (ed && typeof ed.revealBytes === "function") {
              try {
                await ed.focus();
                const revealed = await ed.revealBytes({ offset: off, length: len });
                showToast(
                  revealed
                    ? `Jumped Mardo native canvas to @${formatBytes(off)}`
                    : `Opened Split view alongside native Mardo canvas (@${formatBytes(off)})`,
                  false
                );
              } catch (err) {
                showToast(`Opened Split view (${(err && err.message) || "reveal unavailable"})`, false);
              }
            } else {
              showToast(`Opened Split view alongside native Mardo canvas (@${formatBytes(off)})`, false);
            }
          }
        } else if (data.type === "togglePin") {
          togglePin(data.event);
        } else if (data.type === "unpinOffset") {
          const idx = state.pinned.findIndex((p) => p.offset === Number(data.offset));
          if (idx >= 0) state.pinned.splice(idx, 1);
          recomputeChecklist();
        } else if (data.type === "copyRaw") {
          await mardo.clipboard({ mode: "write", text: String(data.text || "") });
          showToast("Copied raw NDJSON line to clipboard.", false);
        } else if (data.type === "exportReport") {
          await handleExportMarkdown(data);
        } else if (data.type === "publishReport") {
          await handlePublishToSupabase(data);
        } else if (data.type === "cancelActivity") {
          if (state.pullCtx) {
            state.pullCtx.cancelled = true;
            if (state.pullStream) {
              try { state.pullStream.kill(); } catch (_) {}
            }
          }
        } else if (data.type === "dismissActivity") {
          state.activity.phase = "idle";
        } else if (data.type === "reconnectSupabase") {
          state.busy = true;
          startActivity({
            title: "Connecting to Supabase CLI",
            command: "supabase projects list --output-format json",
            pct: -1,
            statsLeft: "Detecting local .env + CLI projects…",
          });
          await refreshSupabaseAll();
          state.busy = false;
          finishActivity({
            ok: state.supabase.connected || state.supabase.cliLoggedIn,
            title: state.supabase.connected ? `Connected: ${state.supabase.projectRef}` : "Supabase Discovery",
            statsLeft: state.supabase.connected ? state.supabase.supabaseUrl : (state.supabase.cliLoggedIn ? "CLI ready" : "Not logged in"),
            statsRight: `${state.supabase.projects.length} project(s)`,
            line: state.supabase.connected
              ? `Active project ${state.supabase.projectRef} · ${state.recentIncidents.length} reports, ${state.recentTelemetry.length} telemetry events ✓`
              : "Run `supabase login` in your terminal, then click Reconnect.",
          });
        } else if (data.type === "selectProject") {
          state.busy = true;
          startActivity({
            title: `Switching to ${data.projectRef}`,
            command: `supabase projects api-keys --remote=${data.projectRef} --output-format json`,
            pct: -1,
            statsLeft: "Fetching publishable key & telemetry…",
          });
          state.supabase = await sbClient.selectProject(data.projectRef);
          if (state.supabase.connected) {
            state.recentIncidents = await sbClient.fetchRecentIncidents();
            state.recentTelemetry = await sbClient.fetchRecentTelemetry();
          }
          recomputeChecklist();
          state.busy = false;
          finishActivity({
            ok: state.supabase.connected,
            title: `Connected: ${data.projectRef}`,
            statsLeft: state.supabase.supabaseUrl,
            statsRight: `${state.recentIncidents.length} reports`,
            line: `Switched to ${data.projectRef} ✓`,
          });
        } else if (data.type === "pullRemoteLogs") {
          await startStreamingLogPull({ service: data.service || "all", since: data.since || "1h", winId });
        } else if (data.type === "triggerBurst") {
          state.busy = true;
          const ref = state.supabase.projectRef || "supabase";
          startActivity({
            title: "Triggering Live Incident Burst",
            command: `POST https://${ref}.supabase.co/functions/v1/traffic-burst`,
            pct: -1,
            statsLeft: "Running DB writes + RLS denial + Storage + Realtime…",
          });
          const res = await sbClient.triggerTrafficBurst(data.scenario || "checkout-deadlock");
          state.busy = false;
          if (res.ok) {
            state.recentTelemetry = await sbClient.fetchRecentTelemetry();
            const d = res.data || {};
            pushActivityLine(`orders_inserted=${d.orders_inserted ?? 0} · rls_denied_verified=${Boolean(d.rls_denied_verified)}`, "ok");
            if (d.storage_path) pushActivityLine(`storage: incident-artifacts/${d.storage_path}`, "ok");
            finishActivity({
              ok: true,
              title: "Live Incident Burst Fired",
              statsLeft: `trace_id: ${d.trace_id || "ok"}`,
              statsRight: `${d.elapsed_ms || 0} ms`,
              line: `Realtime telemetry emitted — click 'Pull Live Logs' to inspect in Mardo ✓`,
            });
          } else {
            finishActivity({ ok: false, title: "Incident Burst Failed", line: res.error || "Burst failed" });
          }
        } else if (data.type === "openLocalLog") {
          const arch = state.localArchives.find((a) => a.path === data.path);
          if (!arch) {
            showToast("Log archive not found on disk. Open any .ndjson/.log file via File → Open…", true);
            return;
          }
          startActivity({
            title: `Opening ${arch.name}`,
            command: `open -a Mardo ${arch.path}`,
            pct: 50,
            statsLeft: "Launching Mardo mmap viewer…",
          });
          const ok = await openAnyFileInMardo(arch.path, winId);
          finishActivity({
            ok,
            title: ok ? `Opened ${arch.name}` : `Failed to Open ${arch.name}`,
            statsLeft: ok ? "Mounted in Structured Log Studio" : "Check file path",
            line: ok ? `${arch.path} ✓` : `Could not open ${arch.path}`,
          });
        } else if (data.type === "runChecklistAudit") {
          state.busy = true;
          const ref = state.supabase.projectRef || "local";
          startActivity({
            title: "Running Dreambase 17-Point Audit",
            command: `POST https://${ref}.supabase.co/functions/v1/incident-triage`,
            pct: -1,
            statsLeft: "Querying Postgres catalog RPC + log patterns…",
          });
          const res = await sbClient.runLiveDiagnostics(state.pinned);
          state.supabase = sbClient.snapshot();
          recomputeChecklist();
          state.busy = false;
          if (res.ok) {
            const db = res.dbDiagnostics || {};
            pushActivityLine(`Postgres ${db.postgres_version || ""} · ${db.total_public_tables ?? 0} public tables · ${(db.tables_without_rls || []).length} missing RLS`, "ok");
            finishActivity({
              ok: true,
              title: `Dreambase Audit (${res.triage?.score ?? 100}%)`,
              statsLeft: `${res.triage?.pass_count ?? 0} pass · ${res.triage?.warn_count ?? 0} warn · ${res.triage?.fail_count ?? 0} fail`,
              statsRight: "dreambase.com",
              line: "Audit persisted to public.launch_checklist_runs ✓",
            });
          } else {
            finishActivity({
              ok: !state.supabase.connected,
              title: "Checklist Evaluated Locally",
              statsLeft: "Based on active log window",
              line: res.error || "Connect hosted project for live Postgres catalog RPC.",
              lineKind: "warn",
            });
          }
        } else if (data.type === "refreshFeed") {
          state.recentIncidents = await sbClient.fetchRecentIncidents();
          state.recentTelemetry = await sbClient.fetchRecentTelemetry();
        } else if (data.type === "openIncidentMarkdown" && data.report) {
          const full = state.recentIncidents.find((r) => r && r.id === data.report.id) || data.report;
          const md = full.markdown_body || `# ${full.title}\n\n${full.summary || ""}`;
          await openMarkdownDocument(md, `supabase-report-${String(full.id || "view").slice(0, 8)}.md`);
        }
      },
      execOutput({ id, stream, text }) {
        if (id === state.pullStreamId) {
          state.skipNextRender = false;
          handlePullChunk(stream, text);
          return;
        }
        if (stream !== "stdout") {
          state.skipNextRender = true;
          return;
        }
        if (id === state.sliceStreamId) {
          state.sliceStdout += text;
          let handled = false;
          let nl;
          while ((nl = state.sliceStdout.indexOf("\n")) >= 0) {
            const line = state.sliceStdout.slice(0, nl);
            state.sliceStdout = state.sliceStdout.slice(nl + 1);
            handleSliceLine(line);
            handled = true;
          }
          state.skipNextRender = !handled;
        } else if (id === state.searchStreamId) {
          state.searchStdout += text;
          let sawImportant = false;
          let sawProgress = false;
          let nl;
          while ((nl = state.searchStdout.indexOf("\n")) >= 0) {
            const line = state.searchStdout.slice(0, nl);
            state.searchStdout = state.searchStdout.slice(nl + 1);
            const kind = handleSuperSearchLine(line);
            if (kind === "progress") sawProgress = true;
            else if (kind !== "ignore") sawImportant = true;
          }
          if (sawImportant) {
            state.skipNextRender = false;
          } else if (sawProgress) {
            const now = Date.now();
            if (now - state.lastProgressRenderAt >= 250) {
              state.lastProgressRenderAt = now;
              state.skipNextRender = false;
            } else {
              state.skipNextRender = true;
            }
          } else {
            state.skipNextRender = true;
          }
        } else {
          state.skipNextRender = true;
        }
      },
      async execExit({ id, code }) {
        state.skipNextRender = false;
        if (id === state.pullStreamId) {
          await finalizePullStream(code);
          return;
        }
        if (id === state.sliceStreamId) {
          state.sliceStream = null;
          state.sliceStreamId = null;
          if (code !== 0 && code !== null && state.windowEvents.length === 0) {
            state.searching = false;
            if (!state.statusBanner || state.statusBanner.startsWith("Opening")) {
              state.statusBanner = `Structured log reader exited (${code})`;
            }
          }
        }
        if (id === state.searchStreamId) {
          state.searchStream = null;
          state.searchStreamId = null;
          if (code !== 0 && code !== null) {
            state.indexPhase = "unavailable";
          }
        }
      },
    },
    onRender() {
      if (state.skipNextRender) {
        state.skipNextRender = false;
        return false;
      }
      const items = [];
      const app = mardo.appInfo();

      // Single O(E) scan instead of O(W * E) sync IPC roundtrips
      const editorByWin = new Map();
      for (const edId of app.editors) {
        const info = mardo.editorInfo({ editor: edId });
        if (!info || !info.window) continue;
        const prev = editorByWin.get(info.window);
        if (!prev || info.focused || (info.id === state.activeEditor && !prev.focused)) {
          editorByWin.set(info.window, info);
        }
      }

      const leanIncidents = state.recentIncidents.map((r) => ({
        id: r.id,
        created_at: r.created_at,
        title: r.title,
        severity: r.severity,
        summary: r.summary,
        source_file: r.source_file,
        source_bytes: r.source_bytes,
        evidence_count: r.evidence_count,
        checklist_score: r.checklist_score,
        storage_md_path: r.storage_md_path,
        author_label: r.author_label,
      }));

      for (const winId of app.windows) {
        const info = editorByWin.get(winId) || null;
        const isLog = Boolean(info && info.path && isLogPath(info.path));
        const isActiveLog = isLog && (!state.filePath || info.path === state.filePath);
        const viewMode = state.viewModeByWin.get(winId) || defaultMode();

        if (isActiveLog && viewMode !== "Raw") {
          const viewerData = {
            fileName: state.fileName,
            fileBytes: state.fileBytes,
            estimatedLines: state.estimatedLines,
            viewMode,
            mode: state.mode,
            anchorOffset: state.anchorOffset,
            hasPrev: state.hasPrev,
            hasNext: state.hasNext,
            timelineBuckets: state.timelineBuckets,
            timelineElapsedMs: state.timelineElapsedMs,
            events: state.mode === "search" ? state.searchEvents : state.windowEvents,
            pinnedOffsets: state.pinned.map((p) => p.offset),
            rawQuery: state.rawQuery,
            filterLevel: state.filterLevel,
            filterStream: state.filterStream,
            searching: state.searching,
            hasMore: state.hasMore,
            statusBanner: state.statusBanner,
            metricsSummary: state.metricsSummary,
            indexPhase: state.indexPhase,
            indexPctDone: state.indexPctDone,
            gibPerSec: state.gibPerSec,
            indexCached: state.indexCached,
            indexBytes: state.indexBytes,
            indexSizePct: state.indexSizePct,
          };

          const children = viewMode === "Split"
            ? [
                { id: "sls-viewer-" + winId, kind: "html", html: VIEWER_HTML, data: viewerData, grow: 3 },
                { id: "sls-raw-" + winId, kind: "editor", editor: info.id, grow: 2 },
              ]
            : [
                { id: "sls-viewer-" + winId, kind: "html", html: VIEWER_HTML, data: viewerData, grow: 1 },
              ];

          items.push({
            id: "sls-layout-" + winId,
            kind: "layout",
            at: { window: winId },
            layout: { axis: "row", children },
          });
        } else if (isLog) {
          items.push({
            id: "sls-raw-pill-" + winId,
            kind: "text",
            at: { window: winId, place: "bottom-left" },
            text: "Open Structured Log View",
            click: { action: "open-structured", window: winId },
            style: "color: var(--mardo-accent); font-size: 11px; font-weight: 600;",
          });
        }

        const sidebarOpen = state.sidebarOpenByWin.has(winId)
          ? (isActiveLog ? Boolean(state.sidebarOpenByWin.get(winId)) : Boolean(state.sidebarOpenByWin.get(winId)) && !isLog)
          : (isActiveLog && shouldAutoOpenSidebar());
        if (sidebarOpen) {
          items.push({
            id: "sls-sidebar-" + winId,
            kind: "html",
            at: { window: winId, place: sidebarPlace() },
            html: SIDEBAR_HTML,
            data: {
              supabase: state.supabase,
              checklist: state.checklist,
              pinned: state.pinned,
              recentIncidents: leanIncidents,
              recentTelemetry: state.recentTelemetry,
              localArchives: state.localArchives,
              busy: state.busy,
              toast: state.toast,
              activity: state.activity,
            },
          });
        } else {
          items.push({
            id: "sls-sb-pill-" + winId,
            kind: "text",
            at: { window: winId, place: "bottom-right" },
            text: state.supabase.connected ? `Supabase (${state.supabase.projectRef})` : "Supabase Studio",
            click: { action: "open-sidebar", window: winId },
            style: "color: var(--mardo-accent); font-size: 11px;",
          });
        }
      }

      return items;
    },
    onUnload() {
      killStreams();
      killPullStream();
    },
  };
}
