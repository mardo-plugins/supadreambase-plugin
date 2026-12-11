// 120 Hz read-only rAF dirty-bit Structured Log Viewer over a fixed recycled DOM pool.
const ROW_HEIGHT = 66;
const POOL_SIZE = 32;

const DIRTY_STATE = 1;
const DIRTY_LIST = 2;
const DIRTY_SEL = 4;
const DIRTY_TIMELINE = 8;
const DIRTY_INSP = 16;

const itemEl = document.querySelector('mardo-item[item^="sls-viewer"]') ?? document.querySelector("mardo-item");
const root = document.querySelector(".sls-root");
const fileNameEl = document.getElementById("sls-filename");
const sizePillEl = document.getElementById("sls-size-pill");
const indexPillEl = document.getElementById("sls-index-pill");
const modeBtns = Array.from(document.querySelectorAll(".sls-seg-btn"));
const exportBtn = document.getElementById("sls-export-btn");
const inputEl = document.getElementById("sls-input");
const caseBtn = document.getElementById("sls-case");
const clearBtn = document.getElementById("sls-clear");
const levelChips = Array.from(document.querySelectorAll("[data-level]"));
const streamChips = Array.from(document.querySelectorAll("[data-stream]"));
const needleBar = document.getElementById("sls-needles");
const metricsLeft = document.getElementById("sls-metrics-left");
const metricsRight = document.getElementById("sls-metrics-right");
const progressWrap = document.getElementById("sls-progress-wrap");
const progressFill = document.getElementById("sls-progress-fill");
const timelineLabel = document.getElementById("sls-timeline-label");
const timelineBars = document.getElementById("sls-timeline-bars");
const timelineNeedle = document.getElementById("sls-tneedle");
const prevWinBtn = document.getElementById("sls-prev-win");
const nextWinBtn = document.getElementById("sls-next-win");
const viewport = document.getElementById("sls-viewport");
const spacer = document.getElementById("sls-spacer");
const emptyEl = document.getElementById("sls-empty");
const loadMoreWrap = document.getElementById("sls-load-more");
const loadMoreBtn = document.getElementById("sls-load-more-btn");

const inspectorEl = document.getElementById("sls-inspector");
const inspCloseBtn = document.getElementById("sls-insp-close");
const inspTitle = document.getElementById("sls-insp-title");
const inspMsg = document.getElementById("sls-insp-msg");
const inspMeta = document.getElementById("sls-insp-meta");
const inspCorr = document.getElementById("sls-insp-corr");
const inspJson = document.getElementById("sls-insp-json");
const inspPinBtn = document.getElementById("sls-insp-pin");
const inspRawBtn = document.getElementById("sls-insp-raw");
const inspNearbyBtn = document.getElementById("sls-insp-nearby");
const inspCopyBtn = document.getElementById("sls-insp-copy");

const S = {
  data: null,
  selected: -1,
  caseSensitive: true,
  dirty: DIRTY_STATE | DIRTY_LIST | DIRTY_SEL | DIRTY_TIMELINE | DIRTY_INSP,
  rafScheduled: false,
  draggingTimeline: false,
  lastRenderedTimelineSig: "",
};

// Fixed recycled DOM slot pool (0 DOM allocations during scroll)
const pool = [];
for (let i = 0; i < POOL_SIZE; i++) {
  const row = document.createElement("div");
  row.className = "sls-row";
  row.style.display = "none";

  const head = document.createElement("div");
  head.className = "sls-row-head";

  const ts = document.createElement("span");
  ts.className = "sls-ts";
  const tsText = document.createTextNode("");
  ts.appendChild(tsText);

  const dotSep = document.createTextNode(" · ");

  const svc = document.createElement("span");
  svc.className = "sls-svc";
  const svcText = document.createTextNode("");
  svc.appendChild(svcText);

  const badge = document.createElement("span");
  badge.className = "sls-badge info";
  const badgeText = document.createTextNode("");
  badge.appendChild(badgeText);

  const stat = document.createElement("span");
  stat.className = "sls-stat";
  const statText = document.createTextNode("");
  stat.appendChild(statText);

  const off = document.createElement("span");
  off.className = "sls-off";
  const offText = document.createTextNode("");
  off.appendChild(offText);

  const pin = document.createElement("button");
  pin.className = "sls-pin";
  const pinText = document.createTextNode("Pin");
  pin.appendChild(pinText);

  head.append(ts, dotSep, svc, badge, stat, off, pin);

  const msg = document.createElement("div");
  msg.className = "sls-msg";
  const msgText = document.createTextNode("");
  msg.appendChild(msgText);

  row.append(head, msg);
  spacer.appendChild(row);

  pool.push({
    el: row,
    tsText,
    svcText,
    badge,
    badgeText,
    statText,
    offText,
    pin,
    pinText,
    msgText,
    rowIndex: -1,
  });
}

function schedule(flags) {
  S.dirty |= flags;
  if (!S.rafScheduled) {
    S.rafScheduled = true;
    requestAnimationFrame(renderFrame);
  }
}

function send(payload) {
  if (typeof mardo !== "undefined" && mardo.send && itemEl) {
    mardo.send({ id: itemEl.getAttribute("item"), data: payload });
  }
}

function formatBytes(b) {
  if (!Number.isFinite(b) || b <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let u = 0, v = b;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return v.toFixed(u === 0 ? 0 : (v >= 100 ? 1 : 2)) + " " + units[u];
}

function activeEvents() {
  return (S.data && Array.isArray(S.data.events)) ? S.data.events : [];
}

function isPinned(offset) {
  const pinnedSet = (S.data && Array.isArray(S.data.pinnedOffsets)) ? S.data.pinnedOffsets : [];
  return pinnedSet.includes(offset);
}

// --- Input handlers (only mutate S or emit messages) ---

root.addEventListener("mousedown", () => {
  if (document.activeElement !== inputEl) {
    root.focus({ preventScroll: true });
  }
});

let searchTimer = null;
function dispatchQuery(immediate) {
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
  const run = () => {
    send({
      type: "query",
      rawQuery: inputEl.value,
      caseSensitive: S.caseSensitive,
    });
  };
  if (immediate) run();
  else searchTimer = setTimeout(run, 160);
}

inputEl.addEventListener("input", () => dispatchQuery(false));
inputEl.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    dispatchQuery(true);
  } else if (ev.key === "Escape") {
    inputEl.blur();
  }
});

caseBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  S.caseSensitive = !S.caseSensitive;
  caseBtn.classList.toggle("active", S.caseSensitive);
  dispatchQuery(true);
});

clearBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  inputEl.value = "";
  send({ type: "clearFilters" });
});

for (const btn of modeBtns) {
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    send({ type: "setViewMode", mode: btn.dataset.mode });
  });
}

exportBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "exportReport" });
});

for (const chip of levelChips) {
  chip.addEventListener("click", (ev) => {
    ev.preventDefault();
    send({ type: "setLevel", level: chip.dataset.level });
  });
}

for (const chip of streamChips) {
  chip.addEventListener("click", (ev) => {
    ev.preventDefault();
    send({ type: "setStream", stream: chip.dataset.stream });
  });
}

needleBar.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-needle]");
  if (!btn) return;
  ev.preventDefault();
  const q = btn.dataset.needle;
  inputEl.value = q;
  S.caseSensitive = true;
  caseBtn.classList.add("active");
  send({ type: "query", rawQuery: q, caseSensitive: true, clearQuickFilters: true });
});

prevWinBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "stepWindow", dir: -1 });
});

nextWinBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "stepWindow", dir: 1 });
});

loadMoreBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  send({ type: "loadMore" });
});

// Timeline scrubbing (jump to any byte offset in 50 GiB in <1 ms)
let scrubRaf = false;
let pendingScrubFrac = -1;
function scrubAtClientX(clientX) {
  const rect = timelineBars.getBoundingClientRect();
  if (rect.width <= 0) return;
  const frac = Math.max(0, Math.min(0.9995, (clientX - rect.left) / rect.width));
  pendingScrubFrac = frac;
  if (!scrubRaf) {
    scrubRaf = true;
    requestAnimationFrame(() => {
      scrubRaf = false;
      if (pendingScrubFrac >= 0) {
        const f = pendingScrubFrac;
        pendingScrubFrac = -1;
        send({ type: "scrubFraction", fraction: f });
      }
    });
  }
}

timelineBars.addEventListener("mousedown", (ev) => {
  ev.preventDefault();
  S.draggingTimeline = true;
  scrubAtClientX(ev.clientX);
});
window.addEventListener("mousemove", (ev) => {
  if (!S.draggingTimeline) return;
  scrubAtClientX(ev.clientX);
});
window.addEventListener("mouseup", () => { S.draggingTimeline = false; });

viewport.addEventListener("scroll", () => schedule(DIRTY_LIST), { passive: true });

spacer.addEventListener("click", (ev) => {
  const pinBtn = ev.target.closest(".sls-pin");
  const row = ev.target.closest(".sls-row");
  if (!row) return;
  ev.preventDefault();
  ev.stopPropagation();
  const idx = Number(row.dataset.rowIndex);
  const events = activeEvents();
  if (!Number.isInteger(idx) || idx < 0 || idx >= events.length) return;
  const evObj = events[idx];
  if (pinBtn) {
    send({ type: "togglePin", event: evObj });
    return;
  }
  S.selected = idx;
  schedule(DIRTY_SEL | DIRTY_INSP);
});

inspCloseBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  S.selected = -1;
  schedule(DIRTY_SEL | DIRTY_INSP);
});

inspPinBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  const evObj = activeEvents()[S.selected];
  if (evObj) send({ type: "togglePin", event: evObj });
});

inspRawBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  const evObj = activeEvents()[S.selected];
  if (evObj) send({ type: "jumpRaw", offset: evObj.offset, length: evObj.length });
});

inspNearbyBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  const evObj = activeEvents()[S.selected];
  if (evObj) send({ type: "jumpWindow", offset: evObj.offset });
});

inspCopyBtn.addEventListener("click", (ev) => {
  ev.preventDefault();
  const evObj = activeEvents()[S.selected];
  if (evObj) send({ type: "copyRaw", text: evObj.raw || "" });
});

inspCorr.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-corr-query]");
  if (!btn) return;
  ev.preventDefault();
  const q = btn.dataset.corrQuery;
  inputEl.value = q;
  S.caseSensitive = true;
  caseBtn.classList.add("active");
  send({ type: "query", rawQuery: q, caseSensitive: true, clearQuickFilters: true });
});

document.addEventListener("keydown", (ev) => {
  if (document.activeElement === inputEl) return;
  const events = activeEvents();
  if (ev.key === "ArrowDown" && events.length > 0) {
    ev.preventDefault();
    S.selected = Math.min(events.length - 1, S.selected + 1);
    ensureVisible(S.selected);
    schedule(DIRTY_SEL | DIRTY_INSP);
  } else if (ev.key === "ArrowUp" && events.length > 0) {
    ev.preventDefault();
    S.selected = Math.max(0, S.selected - 1);
    ensureVisible(S.selected);
    schedule(DIRTY_SEL | DIRTY_INSP);
  } else if (ev.key === "/" && !ev.metaKey && !ev.ctrlKey) {
    ev.preventDefault();
    inputEl.focus();
    inputEl.select();
  } else if (ev.key === "p" && S.selected >= 0 && events[S.selected]) {
    ev.preventDefault();
    send({ type: "togglePin", event: events[S.selected] });
  }
});

function ensureVisible(idx) {
  const top = idx * ROW_HEIGHT;
  const bot = top + ROW_HEIGHT;
  if (top < viewport.scrollTop) viewport.scrollTop = top;
  else if (bot > viewport.scrollTop + viewport.clientHeight) {
    viewport.scrollTop = bot - viewport.clientHeight;
  }
}

// --- 120 Hz Render Loop ---

function renderFrame() {
  S.rafScheduled = false;
  const flags = S.dirty;
  S.dirty = 0;

  // Read phase
  const scrollTop = viewport.scrollTop;
  const viewH = viewport.clientHeight || 500;
  const d = S.data || {};
  const events = activeEvents();

  // Write phase
  if (flags & DIRTY_STATE) {
    fileNameEl.textContent = d.fileName || "No log open";
    const estStr = d.estimatedLines > 0 ? ` · ~${Number(d.estimatedLines).toLocaleString()} lines` : "";
    sizePillEl.textContent = d.fileBytes ? `${formatBytes(d.fileBytes)}${estStr}` : "Ready";

    if (d.indexPhase === "indexing") {
      indexPillEl.textContent = `Indexing ${Number(d.indexPctDone || 0).toFixed(1)}% (${Number(d.gibPerSec || 0).toFixed(2)} GiB/s)`;
      progressWrap.style.display = "block";
      progressFill.style.width = `${Math.min(100, Number(d.indexPctDone || 0)).toFixed(1)}%`;
    } else if (d.indexPhase === "ready") {
      const idxText = d.indexBytes > 0
        ? `${d.indexCached ? "Cached" : "Indexed"} ${formatBytes(d.indexBytes)} (${Number(d.indexSizePct || 0).toFixed(2)}%)`
        : "Direct slice reader";
      indexPillEl.textContent = idxText;
      progressWrap.style.display = "none";
    } else {
      indexPillEl.textContent = d.indexPhase === "unavailable" ? "Slice mode" : "Preparing…";
      progressWrap.style.display = "none";
    }

    const pinCount = Array.isArray(d.pinnedOffsets) ? d.pinnedOffsets.length : 0;
    exportBtn.textContent = pinCount > 0 ? `Export MD (${pinCount})` : "Export MD";

    for (const btn of modeBtns) {
      btn.classList.toggle("active", btn.dataset.mode === (d.viewMode || "Structured"));
    }
    for (const chip of levelChips) {
      chip.classList.toggle("active", chip.dataset.level === (d.filterLevel || ""));
    }
    for (const chip of streamChips) {
      chip.classList.toggle("active", chip.dataset.stream === (d.filterStream || ""));
    }

    if (typeof d.rawQuery === "string" && document.activeElement !== inputEl && inputEl.value !== d.rawQuery) {
      inputEl.value = d.rawQuery;
    }

    // Show quick 50 GiB demo incident chips when inspecting the large log
    const showDemoNeedles = d.fileBytes > 100 * 1024 * 1024;
    needleBar.style.display = showDemoNeedles ? "inline-flex" : "none";

    metricsLeft.textContent = d.statusBanner || "";
    metricsRight.textContent = d.metricsSummary || "";

    prevWinBtn.disabled = !d.hasPrev || d.mode === "search";
    nextWinBtn.disabled = !d.hasNext || d.mode === "search";
    loadMoreWrap.classList.toggle("hidden", !(d.mode === "search" && d.hasMore));
  }

  if (flags & DIRTY_TIMELINE) {
    const bkts = Array.isArray(d.timelineBuckets) ? d.timelineBuckets : [];
    const sig = `${d.fileBytes}:${bkts.length}:${d.timelineElapsedMs}`;
    if (sig !== S.lastRenderedTimelineSig) {
      S.lastRenderedTimelineSig = sig;
      // Rebuild static 64 bars once per file/timeline refresh (never on scroll)
      const frag = document.createDocumentFragment();
      let maxTotal = 1;
      for (const b of bkts) if (b.total > maxTotal) maxTotal = b.total;
      for (const b of bkts) {
        const col = document.createElement("div");
        col.className = "sls-tbar";
        col.title = `@${formatBytes(b.offset)} · ${b.error} err / ${b.warn} warn / ${b.info} info`;
        const errH = Math.min(100, Math.round((b.error / Math.max(1, b.total)) * 100));
        const warnH = Math.min(100 - errH, Math.round((b.warn / Math.max(1, b.total)) * 100));
        const totalScale = Math.max(18, Math.round((b.total / maxTotal) * 100));
        if (b.error > 0) {
          const e = document.createElement("div");
          e.className = "sls-tbar-err";
          e.style.height = `${Math.max(14, Math.round((errH * totalScale) / 100))}%`;
          col.appendChild(e);
        }
        if (b.warn > 0) {
          const w = document.createElement("div");
          w.className = "sls-tbar-warn";
          w.style.height = `${Math.max(10, Math.round((warnH * totalScale) / 100))}%`;
          col.appendChild(w);
        }
        const inf = document.createElement("div");
        inf.className = "sls-tbar-info";
        inf.style.height = `${Math.max(12, Math.round(((100 - errH - warnH) * totalScale) / 100))}%`;
        col.appendChild(inf);
        frag.appendChild(col);
      }
      timelineBars.replaceChildren(frag, timelineNeedle);
    }

    const fb = Number(d.fileBytes || 0);
    const anchor = Number(d.anchorOffset || 0);
    const pct = fb > 0 ? Math.max(0, Math.min(100, (anchor / fb) * 100)) : 0;
    timelineNeedle.style.left = `${pct.toFixed(2)}%`;
    timelineLabel.textContent = fb > 0
      ? `Position: @${formatBytes(anchor)} / ${formatBytes(fb)} (${pct.toFixed(1)}%) — click or drag anywhere to jump`
      : "Open any .ndjson, .jsonl, or .log file";
  }

  if (flags & (DIRTY_LIST | DIRTY_SEL | DIRTY_STATE)) {
    spacer.style.height = `${events.length * ROW_HEIGHT}px`;
    if (events.length === 0) {
      emptyEl.style.display = "block";
      emptyEl.textContent = d.searching
        ? "Searching 50 GiB index…"
        : (d.mode === "search" ? "No matching log events found." : "Loading log window…");
      for (let i = 0; i < POOL_SIZE; i++) pool[i].el.style.display = "none";
    } else {
      emptyEl.style.display = "none";
      const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 2);
      const visible = Math.min(POOL_SIZE, Math.ceil(viewH / ROW_HEIGHT) + 5);
      const last = Math.min(events.length, first + visible);

      for (let i = 0; i < POOL_SIZE; i++) {
        const idx = first + i;
        const slot = pool[i];
        if (idx >= last) {
          slot.el.style.display = "none";
          slot.rowIndex = -1;
          continue;
        }
        const ev = events[idx];
        const pinned = isPinned(ev.offset);
        slot.el.style.display = "flex";
        slot.el.style.transform = `translate3d(0,${idx * ROW_HEIGHT}px,0)`;
        slot.el.dataset.rowIndex = String(idx);
        slot.el.className = `sls-row lvl-${ev.levelKey || "info"}${idx === S.selected ? " selected" : ""}`;

        if (slot.rowIndex !== idx || (flags & DIRTY_STATE)) {
          slot.rowIndex = idx;
          slot.tsText.nodeValue = ev.tsShort || "--:--:--";
          slot.svcText.nodeValue = ev.service || "App";
          slot.badge.className = `sls-badge ${ev.levelKey || "info"}`;
          slot.badgeText.nodeValue = ev.level || "INFO";
          const parts = [];
          if (ev.statusCode) parts.push(`HTTP ${ev.statusCode}`);
          if (ev.durationMs != null) parts.push(`${ev.durationMs}ms`);
          slot.statText.nodeValue = parts.join(" · ");
          slot.offText.nodeValue = `@${formatBytes(ev.offset)}`;
          slot.pin.className = pinned ? "sls-pin pinned" : "sls-pin";
          slot.pinText.nodeValue = pinned ? "Pinned ✓" : "Pin";
          slot.msgText.nodeValue = ev.message || "";
        }
      }
    }
  }

  if (flags & (DIRTY_INSP | DIRTY_STATE)) {
    const ev = (S.selected >= 0 && S.selected < events.length) ? events[S.selected] : null;
    if (!ev) {
      inspectorEl.classList.add("hidden");
    } else {
      inspectorEl.classList.remove("hidden");
      inspTitle.textContent = `${ev.service} · ${ev.level} · @${formatBytes(ev.offset)}`;
      inspMsg.textContent = ev.message || "";
      inspMeta.textContent = `${ev.tsIso || ev.tsShort}  ·  byte ${ev.offset.toLocaleString()} (${ev.length} B)`;
      const pinned = isPinned(ev.offset);
      inspPinBtn.textContent = pinned ? "Unpin Evidence" : "Pin Evidence";
      inspPinBtn.classList.toggle("primary", !pinned);

      // Render correlation chips
      const frag = document.createDocumentFragment();
      const corrs = Array.isArray(ev.correlations) ? ev.correlations : [];
      if (corrs.length === 0) {
        const span = document.createElement("span");
        span.style.fontSize = "11px";
        span.style.color = "var(--mardo-muted)";
        span.textContent = "No correlation IDs on this event.";
        frag.appendChild(span);
      } else {
        for (const c of corrs) {
          const b = document.createElement("button");
          b.className = "sls-corr-btn";
          b.dataset.corrQuery = c.query;
          b.textContent = `${c.label}: ${c.query.length > 26 ? c.query.slice(0, 24) + "…" : c.query}`;
          frag.appendChild(b);
        }
      }
      inspCorr.replaceChildren(frag);

      try {
        inspJson.textContent = JSON.stringify(ev.parsed || JSON.parse(ev.raw), null, 2);
      } catch (_) {
        inspJson.textContent = ev.raw || "";
      }
    }
  }
}

function acceptData(data) {
  const prevEventsLen = activeEvents().length;
  S.data = data;
  const nextEvents = activeEvents();
  if (S.selected >= nextEvents.length) S.selected = nextEvents.length > 0 ? 0 : -1;
  if (prevEventsLen === 0 && nextEvents.length > 0 && data && data.mode === "search") {
    S.selected = 0;
  }
  schedule(DIRTY_STATE | DIRTY_LIST | DIRTY_SEL | DIRTY_TIMELINE | DIRTY_INSP);
}

if (itemEl) {
  itemEl.addEventListener("mardodata", (ev) => acceptData((ev && ev.detail) || itemEl.data));
  if (itemEl.data) acceptData(itemEl.data);
}
schedule(DIRTY_STATE | DIRTY_LIST | DIRTY_TIMELINE | DIRTY_INSP);
