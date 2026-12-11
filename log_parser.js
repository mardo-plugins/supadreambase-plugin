// Structured parser & query compiler for Supabase NDJSON, Log Drains, and generic logs.
// Pure ESM module (zero host dependencies).

const STREAM_LABELS = {
  postgres_logs: { key: "postgres", label: "Postgres" },
  postgres: { key: "postgres", label: "Postgres" },
  auth_logs: { key: "auth", label: "Auth" },
  auth: { key: "auth", label: "Auth" },
  edge_logs: { key: "edge", label: "Edge" },
  api: { key: "edge", label: "API" },
  edge: { key: "edge", label: "Edge" },
  function_logs: { key: "functions", label: "Functions" },
  function_edge_logs: { key: "functions", label: "Functions" },
  functions: { key: "functions", label: "Functions" },
  storage_logs: { key: "storage", label: "Storage" },
  storage: { key: "storage", label: "Storage" },
  realtime_logs: { key: "realtime", label: "Realtime" },
  realtime: { key: "realtime", label: "Realtime" },
};

export function isLogPath(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".ndjson") ||
    lower.endsWith(".jsonl") ||
    lower.endsWith(".log")
  );
}

export function formatTimestamp(rawTs) {
  if (rawTs == null || rawTs === "") return { short: "--:--:--", iso: "" };
  let ms = NaN;
  if (typeof rawTs === "number") {
    if (rawTs > 1e14) ms = Math.floor(rawTs / 1000); // microseconds (Supabase Logflare)
    else if (rawTs > 1e11) ms = rawTs; // milliseconds
    else ms = rawTs * 1000; // seconds
  } else if (typeof rawTs === "string") {
    if (/^\d{13,16}$/.test(rawTs)) {
      const n = Number(rawTs);
      ms = n > 1e14 ? Math.floor(n / 1000) : n;
    } else {
      const parsed = Date.parse(rawTs);
      if (!Number.isNaN(parsed)) ms = parsed;
    }
  }
  if (!Number.isFinite(ms)) return { short: String(rawTs).slice(0, 12), iso: String(rawTs) };
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  const mmm = String(d.getUTCMilliseconds()).padStart(3, "0");
  return {
    short: `${hh}:${mm}:${ss}.${mmm}`,
    iso: d.toISOString(),
  };
}

function normalizeLevel(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toUpperCase();
  if (s === "FATAL" || s === "PANIC" || s === "CRITICAL" || s === "CRIT") return { key: "error", label: "FATAL" };
  if (s === "ERROR" || s === "ERR") return { key: "error", label: "ERROR" };
  if (s === "WARN" || s === "WARNING" || s === "NOTICE") return { key: "warn", label: "WARN" };
  if (s === "DEBUG" || s === "TRACE") return { key: "debug", label: "DEBUG" };
  if (s === "INFO" || s === "LOG") return { key: "info", label: "INFO" };
  return null;
}

function pushCorr(list, seen, label, key, query) {
  if (!query || typeof query !== "string") return;
  const clean = query.trim();
  if (clean.length < 4) return;
  const dedup = key + ":" + clean;
  if (seen.has(dedup)) return;
  seen.add(dedup);
  list.push({ label, key, query: clean });
}

export function parseLogLine(raw, byteOffset, byteLength) {
  const text = typeof raw === "string" ? raw : "";
  const trimmed = text.trim();

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed);
      return parseJsonEvent(obj, trimmed, byteOffset, byteLength);
    } catch (_) {
      // Fall through to plain-text parser
    }
  }
  return parsePlainLogLine(trimmed, byteOffset, byteLength);
}

function parseJsonEvent(rawObj, raw, byteOffset, byteLength) {
  // Unwrap Supabase CLI 3.6+ `--output-format stream-json` envelopes cleanly
  const obj = (rawObj && rawObj.type === "log-entry" && rawObj.data)
    ? {
        id: rawObj.data.id,
        timestamp: rawObj.data.timestamp || rawObj.timestamp || rawObj.data.ts_ms,
        stream: rawObj.data.source || rawObj.service || rawObj.stream,
        level: rawObj.data.level || rawObj.data.severity_text,
        event_message: rawObj.data.event_message || rawObj.line || "",
        metadata: [rawObj.data.log_attributes || rawObj.data],
      }
    : rawObj;

  const ts = formatTimestamp(obj.timestamp ?? obj.ts ?? obj.time ?? obj.created_at);
  const rawStream = String(obj.stream || obj.service || obj.source || obj.component || "").toLowerCase();
  const streamInfo = STREAM_LABELS[rawStream] || { key: "app", label: rawStream ? rawStream.replace(/_logs$/, "") : "App" };

  let meta = obj.metadata;
  const meta0 = Array.isArray(meta) ? meta[0] : (meta && typeof meta === "object" ? meta : null);
  const parsedPg = meta0 && Array.isArray(meta0.parsed) ? meta0.parsed[0] : null;
  const req0 = meta0 && Array.isArray(meta0.request) ? meta0.request[0] : null;
  const res0 = meta0 && Array.isArray(meta0.response) ? meta0.response[0] : null;
  const reqHdr0 = req0 && Array.isArray(req0.headers) ? req0.headers[0] : null;

  let msg = obj.event_message ?? obj.message ?? obj.msg ?? "";
  let nestedAuth = null;
  if (typeof msg === "string" && msg.trim().startsWith("{") && msg.trim().endsWith("}")) {
    try {
      nestedAuth = JSON.parse(msg.trim());
      const pathPart = nestedAuth.path ? ` ${nestedAuth.method || ""} ${nestedAuth.path}` : "";
      const stPart = nestedAuth.status ? ` → ${nestedAuth.status}` : "";
      msg = `${nestedAuth.msg || nestedAuth.error || "event"}${pathPart}${stPart}`.trim();
    } catch (_) {}
  } else if (typeof msg !== "string") {
    msg = JSON.stringify(msg);
  }

  let statusCode =
    res0?.status_code ??
    meta0?.status_code ??
    meta0?.status ??
    nestedAuth?.status ??
    obj.status_code ??
    obj.status ??
    null;
  if (statusCode != null) statusCode = Number(statusCode);

  let durationMs =
    meta0?.execution_time_ms ??
    res0?.origin_time ??
    meta0?.latency_ms ??
    (nestedAuth && typeof nestedAuth.duration === "number" ? Number((nestedAuth.duration / 1e6).toFixed(1)) : null) ??
    obj.duration_ms ??
    null;

  if (durationMs == null && typeof msg === "string") {
    const dm = msg.match(/duration:\s*([\d.]+)\s*ms/i);
    if (dm) durationMs = Number(dm[1]);
  }

  let level =
    normalizeLevel(obj.level) ||
    normalizeLevel(obj.severity) ||
    normalizeLevel(meta0?.severity) ||
    normalizeLevel(meta0?.level) ||
    normalizeLevel(parsedPg?.error_severity) ||
    normalizeLevel(nestedAuth?.level);

  if (!level || level.key === "info") {
    if (statusCode >= 500) level = { key: "error", label: "ERROR" };
    else if (statusCode >= 400) level = { key: "warn", label: "WARN" };
    else if (/\b(ERROR|FATAL|DEADLOCK|DENIED|TIMEOUT|CORRUPT)\b/i.test(msg)) level = { key: "error", label: "ERROR" };
    else if (/\b(WARN|WARNING|SLOW|RETRY)\b/i.test(msg)) level = { key: "warn", label: "WARN" };
  }
  if (!level) level = { key: "info", label: "INFO" };

  // Build concise edge summary if edge_logs pipe-separated
  let headline = msg;
  if (streamInfo.key === "edge" && req0 && res0) {
    headline = `${req0.method || "REQ"} ${res0.status_code || ""} ${req0.path || ""}`.trim();
  }

  // Extract correlation tokens for 1-click Related Event Navigation
  const correlations = [];
  const seen = new Set();
  if (reqHdr0?.cf_ray) pushCorr(correlations, seen, "CF Ray", "cf_ray", String(reqHdr0.cf_ray));
  if (nestedAuth?.request_id) pushCorr(correlations, seen, "Request ID", "request_id", String(nestedAuth.request_id));
  if (meta0?.request_id) pushCorr(correlations, seen, "Request ID", "request_id", String(meta0.request_id));
  if (meta0?.execution_id) pushCorr(correlations, seen, "Execution ID", "execution_id", String(meta0.execution_id));
  if (meta0?.deployment_id) pushCorr(correlations, seen, "Deployment", "deployment_id", String(meta0.deployment_id));
  if (parsedPg?.session_id) pushCorr(correlations, seen, "PG Session", "session_id", String(parsedPg.session_id));
  if (parsedPg?.query_id) pushCorr(correlations, seen, "Query ID", "query_id", String(parsedPg.query_id));
  if (meta0?.channel) pushCorr(correlations, seen, "Channel", "channel", String(meta0.channel));
  if (meta0?.bucket) pushCorr(correlations, seen, "Bucket", "bucket", String(meta0.bucket));
  if (req0?.path) {
    const cleanPath = String(req0.path).split("?")[0];
    if (cleanPath.length >= 10) pushCorr(correlations, seen, "Path", "path", cleanPath);
  }
  if (obj.id && String(obj.id).length >= 10) {
    pushCorr(correlations, seen, "Event ID", "id", String(obj.id));
  }
  // Extract incident/token needles from message (snake_case tokens >= 10 chars)
  const tokMatches = msg.match(/\b[a-zA-Z0-9]+_[a-zA-Z0-9_-]{7,}\b/g);
  if (tokMatches) {
    for (const tok of tokMatches.slice(0, 3)) {
      pushCorr(correlations, seen, "Token", "token", tok);
    }
  }

  return {
    id: obj.id || `off-${byteOffset}`,
    offset: byteOffset,
    length: byteLength,
    tsShort: ts.short,
    tsIso: ts.iso,
    service: streamInfo.label,
    serviceKey: streamInfo.key,
    level: level.label,
    levelKey: level.key,
    statusCode: Number.isFinite(statusCode) ? statusCode : null,
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    message: headline || raw.slice(0, 180),
    correlations,
    parsed: obj,
    raw,
  };
}

function parsePlainLogLine(raw, byteOffset, byteLength) {
  let tsShort = "--:--:--";
  let tsIso = "";
  const isoM = raw.match(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/);
  if (isoM) {
    const f = formatTimestamp(isoM[0]);
    tsShort = f.short;
    tsIso = f.iso;
  }
  let level = { key: "info", label: "INFO" };
  if (/\b(FATAL|PANIC|ERROR|ERR)\b/i.test(raw)) level = { key: "error", label: "ERROR" };
  else if (/\b(WARN|WARNING)\b/i.test(raw)) level = { key: "warn", label: "WARN" };
  else if (/\b(DEBUG|TRACE)\b/i.test(raw)) level = { key: "debug", label: "DEBUG" };

  let service = "Log";
  let serviceKey = "app";
  if (/postgres|pg_|sql/i.test(raw)) { service = "Postgres"; serviceKey = "postgres"; }
  else if (/auth|gotrue|jwt/i.test(raw)) { service = "Auth"; serviceKey = "auth"; }
  else if (/edge|http|rest/i.test(raw)) { service = "Edge"; serviceKey = "edge"; }
  else if (/storage|bucket/i.test(raw)) { service = "Storage"; serviceKey = "storage"; }
  else if (/realtime|websocket/i.test(raw)) { service = "Realtime"; serviceKey = "realtime"; }

  const correlations = [];
  const seen = new Set();
  const uuids = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig);
  if (uuids) pushCorr(correlations, seen, "UUID", "uuid", uuids[0]);

  return {
    id: `off-${byteOffset}`,
    offset: byteOffset,
    length: byteLength,
    tsShort,
    tsIso,
    service,
    serviceKey,
    level: level.label,
    levelKey: level.key,
    statusCode: null,
    durationMs: null,
    message: raw.slice(0, 260),
    correlations,
    parsed: null,
    raw,
  };
}

// Parse structured filter bar input like:
//   "level:error stream:postgres deadlock_tx_749281_orders_lock"
//   "status:504"
export function parseStructuredQuery(input, uiLevel, uiStream) {
  let level = uiLevel || "";
  let stream = uiStream || "";
  let status = "";
  const freeTerms = [];

  const tokens = String(input || "").trim().split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const m = tok.match(/^([a-zA-Z_]+):(.+)$/);
    if (m) {
      const k = m[1].toLowerCase();
      const v = m[2].trim();
      if (k === "level" || k === "severity" || k === "lvl") {
        level = v.toLowerCase();
      } else if (k === "stream" || k === "service" || k === "svc") {
        stream = v.toLowerCase();
      } else if (k === "status" || k === "code") {
        status = v.toLowerCase();
      } else if (k === "ray" || k === "req" || k === "tx" || k === "path" || k === "id") {
        freeTerms.push(v);
      } else {
        freeTerms.push(tok);
      }
    } else {
      freeTerms.push(tok);
    }
  }

  return {
    level,
    stream,
    status,
    query: freeTerms.join(" "),
  };
}

export function formatBytes(b) {
  if (!Number.isFinite(b) || b <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let u = 0;
  let v = b;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return v.toFixed(u === 0 ? 0 : (v >= 100 ? 1 : 2)) + " " + units[u];
}
