// Supabase Log Studio (`mardo.supabase-logs`)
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
        <button class="sb-btn" id="sb-open-50g">Open 50 GiB Archive (supabase-logs-50g.ndjson)</button>
        <button class="sb-btn" id="sb-open-ctrl">Open 128 MiB Control Log</button>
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

export function onLoad({ mardo, settings }) {
  const sbClient = createSupabaseClient({ mardo, settings });

  const state = {
    pluginDir: "",
    nodePath: "/opt/homebrew/bin/node",
    superSearchBin: "",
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

  function sidebarPlace() {
    return settings.sidebarSide === "Left" ? "left" : "right";
  }

  function showToast(text, error = false) {
    state.toast = text ? { text, error } : null;
  }

  function currentTargetEditor(preferredWindow) {
    const app = mardo.appInfo();
    let best = null;
    for (const edId of app.editors) {
      const info = mardo.editorInfo({ editor: edId });
      if (!info) continue;
      if (preferredWindow && info.window === preferredWindow && info.focused) return info;
      if (info.focused) best = info;
      else if (!best && (!preferredWindow || info.window === preferredWindow)) best = info;
    }
    return best;
  }

  async function resolvePaths() {
    if (typeof mardo.pluginInfo === "function") {
      try {
        const pi = mardo.pluginInfo();
        if (pi && pi.dir) state.pluginDir = pi.dir;
      } catch (_) {}
    }
    const probe = await mardo.exec({
      mode: "run",
      program: "/bin/sh",
      args: [
        "-c",
        `echo "NODE=$(command -v node || echo /opt/homebrew/bin/node)";
         for p in "${state.pluginDir}" "$HOME/Library/Application Support/Mardo/Plugins/mardo.supadreambase-plugin.mardoplugin" "/Users/spawrks/dev/active/mardo-plugins/supadreambase-plugin"; do
           if [ -n "$p" ] && [ -f "$p/slice_reader.mjs" ]; then echo "PDIR=$p"; break; fi
         done;
         for b in "$HOME/Library/Application Support/Mardo/Plugins/mardo.large-super-search.mardoplugin/bin/mardo-super-search" "/Users/spawrks/dev/active/mardo-plugins/large-super-search/bin/mardo-super-search"; do
           if [ -x "$b" ]; then echo "SSBIN=$b"; break; fi
         done`,
      ],
      cwd: "/",
      timeoutMs: 4000,
    });
    if (probe && probe.code === 0 && probe.stdout) {
      for (const line of probe.stdout.split(/\r?\n/)) {
        if (line.startsWith("NODE=")) state.nodePath = line.slice(5).trim() || state.nodePath;
        else if (line.startsWith("PDIR=")) state.pluginDir = line.slice(5).trim();
        else if (line.startsWith("SSBIN=")) state.superSearchBin = line.slice(6).trim();
      }
    }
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

    if (!state.pluginDir) await resolvePaths();

    state.activeEditor = info.id;
    state.activeWindow = info.window;
    state.filePath = info.path;
    state.fileName = baseName(info.path);
    state.fileBytes = Number(info.byteCount || 0);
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

    // 1. Start lightweight byte-slice reader (paints 80 structured lines + 64-bucket timeline in <60ms!)
    const sliceId = "sls-slice-" + (++state.streamSeq);
    state.sliceStreamId = sliceId;
    state.sliceStdout = "";
    const sliceStream = await mardo.exec({
      mode: "stream",
      id: sliceId,
      program: state.nodePath,
      args: [`${state.pluginDir}/slice_reader.mjs`, info.path],
      cwd: dirName(info.path),
    });
    if (sliceStream && state.sliceStreamId === sliceId) {
      state.sliceStream = sliceStream;
    } else if (sliceStream) {
      try { sliceStream.kill(); } catch (_) {}
    }

    // 2. Reuse Mardo's existing `mardo-super-search` C11 binary for 50 GiB sub-100ms indexed search!
    if (state.superSearchBin) {
      const ssId = "sls-ss-" + (++state.streamSeq);
      state.searchStreamId = ssId;
      state.searchStdout = "";
      state.indexPhase = "indexing";
      const args = [
        "serve",
        "--file", info.path,
        "--index-dir", "auto",
        "--algo", "min-bloom",
      ];
      if (forceReindex) args.push("--force");
      const ssStream = await mardo.exec({
        mode: "stream",
        id: ssId,
        program: state.superSearchBin,
        args,
        cwd: dirName(info.path),
      });
      if (ssStream && state.searchStreamId === ssId) {
        state.searchStream = ssStream;
      } else if (ssStream) {
        try { ssStream.kill(); } catch (_) {}
      }
    } else {
      state.indexPhase = "unavailable";
    }
  }

  async function writeSlice(obj) {
    if (!state.sliceStream) return;
    await state.sliceStream.write({ text: JSON.stringify(obj) + "\n" });
  }

  async function writeSearch(obj) {
    if (!state.searchStream) return;
    await state.searchStream.write({ text: JSON.stringify(obj) + "\n" });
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

    if (msg.type === "opened") {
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
    if (!trimmed.startsWith("{")) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch (_) { return; }

    if (msg.type === "progress") {
      state.indexPhase = "indexing";
      state.indexPctDone = Number(msg.pct || 0);
      state.gibPerSec = Number(msg.gibPerSec || 0);
    } else if (msg.type === "ready") {
      state.indexPhase = "ready";
      state.indexPctDone = 100;
      state.indexCached = Boolean(msg.cached);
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
    }
  }

  function syncActiveEditor(preferredWindow) {
    const info = currentTargetEditor(preferredWindow);
    if (!info) return;
    state.activeEditor = info.id;
    state.activeWindow = info.window;

    if (info.window && !state.sidebarOpenByWin.has(info.window)) {
      state.sidebarOpenByWin.set(info.window, true);
    }

    if (info.path && isLogPath(info.path)) {
      if (info.window && !state.viewModeByWin.has(info.window)) {
        state.viewModeByWin.set(info.window, defaultMode());
      }
      if (info.path !== state.filePath) {
        void startLogWorkersFor(info, false);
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
    const outDir = String(settings.defaultLogDir || "").trim() || (state.filePath ? dirName(state.filePath) : "/Users/spawrks/dev/active/supabase");
    const safeName = suggestedName || `incident-report-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.md`;
    const fullPath = `${outDir.replace(/\/$/, "")}/${safeName}`;

    const wr = await mardo.exec({
      mode: "run",
      program: state.nodePath,
      args: ["-e", "const fs=require('fs'); fs.writeFileSync(process.argv[1], fs.readFileSync(0,'utf8'));", fullPath],
      cwd: outDir,
      timeoutMs: 8000,
      stdin: markdown,
    });
    if (wr && wr.code === 0) {
      const opened = await openAnyFileInMardo(fullPath, "new");
      if (opened) return { ok: true, path: fullPath };
    }

    // Fallback: open untitled Mardo document and insert Markdown
    const edId = await mardo.openUntitled({ window: "new" });
    if (edId) {
      const ed = mardo.editor({ editor: edId });
      if (ed) ed.edit({ range: [0, 0], text: markdown });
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
    showToast("Publishing Markdown report to Supabase DB + Storage + Realtime…", false);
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
      showToast(`Published to Supabase DB + Storage! Report ID: ${String(pub.report?.id || "").slice(0, 8)}`, false);
      state.recentIncidents = await sbClient.fetchRecentIncidents();
    } else {
      showToast(pub.error || "Publish failed", true);
    }
  }

  async function refreshSupabaseAll() {
    const hints = [];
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
      async ready() {
        await resolvePaths();
        syncActiveEditor(null);
        await refreshSupabaseAll();
      },
      editorLoaded({ window }) {
        syncActiveEditor(window);
      },
      editorChanged({ window }) {
        syncActiveEditor(window);
      },
      editorClosed({ editor, window }) {
        if (editor === state.activeEditor) {
          killStreams();
          state.activeEditor = null;
          state.filePath = null;
          syncActiveEditor(window);
        }
      },
      windowClosed({ window }) {
        state.sidebarOpenByWin.delete(window);
        state.viewModeByWin.delete(window);
        if (window === state.activeWindow) {
          killStreams();
          state.activeWindow = null;
          state.activeEditor = null;
          state.filePath = null;
        }
      },
      async settings() {
        await refreshSupabaseAll();
      },
      async command({ command, window }) {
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
          const next = !(state.sidebarOpenByWin.get(winId) !== false);
          state.sidebarOpenByWin.set(winId, next);
        } else if (command === "export-report") {
          await handleExportMarkdown({});
        } else if (command === "pull-logs") {
          state.sidebarOpenByWin.set(winId, true);
          state.busy = true;
          const res = await sbClient.pullRemoteLogs({ service: "postgres", since: "1h" });
          state.busy = false;
          if (res.ok) {
            showToast(`Pulled ${res.count} live NDJSON lines! Opening…`, false);
            await openAnyFileInMardo(res.path, winId);
          } else {
            showToast(res.error, true);
          }
        } else if (command === "run-checklist") {
          state.sidebarOpenByWin.set(winId, true);
          const diag = await sbClient.runLiveDiagnostics(state.pinned);
          state.supabase = sbClient.snapshot();
          recomputeChecklist();
          showToast(diag.ok ? "Dreambase 17-Point Launch Checklist updated!" : (diag.error || "Audit finished locally"), !diag.ok);
        } else if (command === "reindex") {
          if (info && info.path && isLogPath(info.path)) {
            await startLogWorkersFor(info, true);
          }
        }
      },
      click({ data }) {
        if (!data || !data.window) return;
        if (data.action === "open-sidebar") {
          state.sidebarOpenByWin.set(data.window, true);
        } else if (data.action === "open-structured") {
          state.viewModeByWin.set(data.window, "Structured");
        }
      },
      async message({ window, data }) {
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
          const len = Math.max(0, Math.floor(Number(data.length || 0)));
          if (winId) state.viewModeByWin.set(winId, "Split");
          if (state.activeEditor) {
            const ed = mardo.editor({ editor: state.activeEditor });
            if (ed && typeof ed.revealBytes === "function") {
              ed.revealBytes({ offset: off, length: len, focus: false });
              showToast(`Jumped Mardo native canvas to @${formatBytes(off)} (O(1) revealBytes)`, false);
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
        } else if (data.type === "reconnectSupabase") {
          state.busy = true;
          showToast("Auto-detecting Supabase CLI & project config…", false);
          await refreshSupabaseAll();
          state.busy = false;
          showToast(
            state.supabase.connected
              ? `Connected to ${state.supabase.projectRef}`
              : (state.supabase.cliLoggedIn ? "CLI authenticated — pick a project." : "Run `supabase login` in terminal, then click Reconnect."),
            !state.supabase.connected && !state.supabase.cliLoggedIn
          );
        } else if (data.type === "selectProject") {
          state.busy = true;
          state.supabase = await sbClient.selectProject(data.projectRef);
          if (state.supabase.connected) {
            state.recentIncidents = await sbClient.fetchRecentIncidents();
            state.recentTelemetry = await sbClient.fetchRecentTelemetry();
          }
          recomputeChecklist();
          state.busy = false;
          showToast(`Switched to Supabase project ${data.projectRef}`, false);
        } else if (data.type === "pullRemoteLogs") {
          state.busy = true;
          showToast(`Pulling ${data.service} logs (${data.since}) via supabase CLI…`, false);
          const res = await sbClient.pullRemoteLogs({ service: data.service, since: data.since });
          state.busy = false;
          if (res.ok) {
            showToast(`Pulled ${res.count} live NDJSON lines! Opening in Mardo…`, false);
            await openAnyFileInMardo(res.path, winId);
          } else {
            showToast(res.error || "Pull failed", true);
          }
        } else if (data.type === "triggerBurst") {
          state.busy = true;
          showToast("Invoking traffic-burst Edge Function (DB + RLS + Storage + Realtime)…", false);
          const res = await sbClient.triggerTrafficBurst(data.scenario || "checkout-deadlock");
          state.busy = false;
          if (res.ok) {
            showToast(`Live burst fired! trace_id=${res.data.trace_id} (${res.data.elapsed_ms}ms)`, false);
            state.recentTelemetry = await sbClient.fetchRecentTelemetry();
          } else {
            showToast(res.error || "Burst failed", true);
          }
        } else if (data.type === "openLocalLog") {
          const base = "/Users/spawrks/dev/active/supabase";
          const fname = data.target === "50g" ? "supabase-logs-50g.ndjson" : "supabase-logs-50g.control.ndjson";
          const ok = await openAnyFileInMardo(`${base}/${fname}`, winId);
          if (!ok) showToast(`Could not open ${fname}`, true);
        } else if (data.type === "runChecklistAudit") {
          state.busy = true;
          showToast("Running live Postgres RPC + Dreambase Launch Checklist audit…", false);
          const res = await sbClient.runLiveDiagnostics(state.pinned);
          state.supabase = sbClient.snapshot();
          recomputeChecklist();
          state.busy = false;
          showToast(res.ok ? `Audit complete (score ${res.triage?.score ?? "updated"}%)` : (res.error || "Evaluated against local logs."), !res.ok && state.supabase.connected);
        } else if (data.type === "refreshFeed") {
          state.recentIncidents = await sbClient.fetchRecentIncidents();
          state.recentTelemetry = await sbClient.fetchRecentTelemetry();
        } else if (data.type === "openIncidentMarkdown" && data.report) {
          const md = data.report.markdown_body || `# ${data.report.title}\n\n${data.report.summary || ""}`;
          await openMarkdownDocument(md, `supabase-report-${String(data.report.id || "view").slice(0, 8)}.md`);
        }
      },
      execOutput({ id, stream, text }) {
        if (stream !== "stdout") return;
        if (id === state.sliceStreamId) {
          state.sliceStdout += text;
          let nl;
          while ((nl = state.sliceStdout.indexOf("\n")) >= 0) {
            const line = state.sliceStdout.slice(0, nl);
            state.sliceStdout = state.sliceStdout.slice(nl + 1);
            handleSliceLine(line);
          }
        } else if (id === state.searchStreamId) {
          state.searchStdout += text;
          let nl;
          while ((nl = state.searchStdout.indexOf("\n")) >= 0) {
            const line = state.searchStdout.slice(0, nl);
            state.searchStdout = state.searchStdout.slice(nl + 1);
            handleSuperSearchLine(line);
          }
        }
      },
      execExit({ id }) {
        if (id === state.sliceStreamId) state.sliceStream = null;
        if (id === state.searchStreamId) state.searchStream = null;
      },
    },
    onRender() {
      const items = [];
      const app = mardo.appInfo();

      for (const winId of app.windows) {
        const info = currentTargetEditor(winId);
        const isLog = Boolean(info && info.path && isLogPath(info.path));
        const viewMode = state.viewModeByWin.get(winId) || defaultMode();

        if (isLog && viewMode !== "Raw") {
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
        } else if (isLog && viewMode === "Raw") {
          items.push({
            id: "sls-raw-pill-" + winId,
            kind: "text",
            at: { window: winId, place: "bottom-left" },
            text: "Open Structured Log View",
            click: { action: "open-structured", window: winId },
            style: "color: var(--mardo-accent); font-size: 11px; font-weight: 600;",
          });
        }

        const sidebarOpen = state.sidebarOpenByWin.get(winId) !== false;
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
              recentIncidents: state.recentIncidents,
              recentTelemetry: state.recentTelemetry,
              busy: state.busy,
              toast: state.toast,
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
    },
  };
}
