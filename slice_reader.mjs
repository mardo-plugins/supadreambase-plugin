#!/usr/bin/env node
// Lightweight random-access byte-window & filter reader for multi-GiB NDJSON/log files.
// Complements Mardo's existing `mardo-super-search` index without duplicating search logic.

import fs from "node:fs";
import readline from "node:readline";

process.stdout.on("error", () => process.exit(0));

const filePath = process.argv[2];
if (!filePath) {
  process.stdout.write(JSON.stringify({ type: "error", message: "missing file path" }) + "\n");
  process.exit(1);
}

let fd = -1;
let fileBytes = 0;

function openFile() {
  fd = fs.openSync(filePath, "r");
  fileBytes = fs.fstatSync(fd).size;
}

try {
  openFile();
} catch (err) {
  process.stdout.write(JSON.stringify({ type: "error", message: err.message }) + "\n");
  process.exit(1);
}

function classifyLevel(line) {
  if (
    line.includes('"severity":"ERROR"') ||
    line.includes('"severity":"FATAL"') ||
    line.includes('"error_severity":"ERROR"') ||
    line.includes('"error_severity":"FATAL"') ||
    line.includes('"level":"error"') ||
    line.includes('"level":"fatal"') ||
    line.includes('"status_code":5') ||
    line.includes('"status":5') ||
    line.includes(" | 500 | ") ||
    line.includes(" | 502 | ") ||
    line.includes(" | 503 | ") ||
    line.includes(" | 504 | ") ||
    line.includes("ERROR:") ||
    line.includes("[ERROR]")
  ) return "error";
  if (
    line.includes('"severity":"WARN') ||
    line.includes('"error_severity":"WARNING"') ||
    line.includes('"level":"warn') ||
    line.includes('"status_code":4') ||
    line.includes('"status":4') ||
    line.includes(" | 401 | ") ||
    line.includes(" | 403 | ") ||
    line.includes(" | 404 | ") ||
    line.includes(" | 429 | ") ||
    line.includes("[WARN]")
  ) return "warn";
  if (line.includes('"level":"debug"') || line.includes("[DEBUG]")) return "debug";
  return "info";
}

function classifyStream(line) {
  if (line.includes("postgres_logs") || line.includes('"service":"postgres"') || line.includes("sql_state_code")) return "postgres";
  if (line.includes("auth_logs") || line.includes('"service":"auth"') || line.includes('"component":"api"')) return "auth";
  if (line.includes("edge_logs") || line.includes('"service":"edge"') || line.includes('"cf_ray"')) return "edge";
  if (line.includes("function_logs") || line.includes('"service":"functions"') || line.includes('"execution_id"')) return "functions";
  if (line.includes("storage_logs") || line.includes('"service":"storage"') || line.includes("/storage/v1/")) return "storage";
  if (line.includes("realtime_logs") || line.includes('"service":"realtime"') || line.includes("postgres_changes")) return "realtime";
  return "other";
}

function matchesFilter(line, levelF, streamF, statusF, query, caseSens) {
  if (levelF) {
    const lv = classifyLevel(line);
    const want = levelF === "fatal" ? "error" : levelF;
    if (lv !== want) return false;
  }
  if (streamF) {
    const st = classifyStream(line);
    const want = streamF === "api" ? "edge" : streamF;
    if (st !== want) return false;
  }
  if (statusF) {
    if (statusF === "5xx") {
      if (!line.includes('"status_code":5') && !line.includes('"status":5') && !line.includes(" | 5")) return false;
    } else if (statusF === "4xx") {
      if (!line.includes('"status_code":4') && !line.includes('"status":4') && !line.includes(" | 4")) return false;
    } else if (!line.includes(`"status_code":${statusF}`) && !line.includes(`"status":${statusF}`) && !line.includes(` | ${statusF} | `)) {
      return false;
    }
  }
  if (query) {
    if (caseSens) {
      if (!line.includes(query)) return false;
    } else {
      if (!line.toLowerCase().includes(query.toLowerCase())) return false;
    }
  }
  return true;
}

function readFullLineAt(anyOffset) {
  if (fileBytes === 0) return null;
  const off = Math.max(0, Math.min(fileBytes - 1, Math.floor(anyOffset)));
  const back = Math.min(off, 8192);
  const start = off - back;
  const want = Math.min(fileBytes - start, back + 16384);
  const buf = Buffer.allocUnsafe(want);
  const got = fs.readSync(fd, buf, 0, want, start);
  if (got <= 0) return null;

  const pivot = Math.min(off - start, got - 1);
  let ls = pivot;
  while (ls > 0 && buf[ls - 1] !== 10) ls--;
  let le = pivot;
  while (le < got && buf[le] !== 10) le++;
  let endTrim = le;
  if (endTrim > ls && buf[endTrim - 1] === 13) endTrim--;

  return {
    offset: start + ls,
    length: le - ls,
    raw: buf.subarray(ls, Math.min(endTrim, ls + 12288)).toString("utf8"),
  };
}

function emitWindow(reqId, offset, linesBefore = 10, linesAfter = 80) {
  const t0 = performance.now();
  if (fileBytes === 0) {
    process.stdout.write(JSON.stringify({
      type: "window", id: reqId, fileBytes: 0, anchorOffset: 0,
      windowStart: 0, windowEnd: 0, hasPrev: false, hasNext: false, elapsedMs: 0, lines: [],
    }) + "\n");
    return;
  }

  const clamped = Math.max(0, Math.min(fileBytes - 1, Math.floor(Number(offset) || 0)));
  const beforeCap = Math.min(60, Math.max(0, Number(linesBefore) || 0));
  const afterCap = Math.min(140, Math.max(1, Number(linesAfter) || 80));

  const backBytes = Math.min(128 * 1024, beforeCap * 1600 + 8192);
  const fwdBytes = Math.min(256 * 1024, afterCap * 1600 + 16384);
  const readStart = Math.max(0, clamped - backBytes);
  const readEnd = Math.min(fileBytes, clamped + fwdBytes);
  const want = readEnd - readStart;
  const buf = Buffer.allocUnsafe(want);
  const got = fs.readSync(fd, buf, 0, want, readStart);

  let pos = 0;
  if (readStart > 0) {
    const nl = buf.indexOf(10, 0);
    if (nl >= 0 && nl < got) pos = nl + 1;
  }

  const lines = [];
  while (pos < got) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0 && readStart + got < fileBytes) break;
    const end = nl >= 0 && nl < got ? nl : got;
    let trim = end;
    if (trim > pos && buf[trim - 1] === 13) trim--;
    if (trim > pos) {
      lines.push({
        offset: readStart + pos,
        length: end - pos,
        raw: buf.subarray(pos, Math.min(trim, pos + 12288)).toString("utf8"),
      });
    }
    if (nl < 0) break;
    pos = end + 1;
  }

  let anchorIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (clamped >= l.offset && clamped <= l.offset + l.length) { anchorIdx = i; break; }
    if (l.offset > clamped) { anchorIdx = i; break; }
    anchorIdx = i;
  }

  const first = Math.max(0, anchorIdx - beforeCap);
  const last = Math.min(lines.length, anchorIdx + afterCap);
  const slice = lines.slice(first, last);
  const winStart = slice.length > 0 ? slice[0].offset : clamped;
  const lastLine = slice.length > 0 ? slice[slice.length - 1] : null;
  const winEnd = lastLine ? Math.min(fileBytes, lastLine.offset + lastLine.length + 1) : clamped;
  const anchorOffset = lines[anchorIdx] ? lines[anchorIdx].offset : clamped;

  process.stdout.write(JSON.stringify({
    type: "window",
    id: reqId,
    fileBytes,
    anchorOffset,
    windowStart: winStart,
    windowEnd: winEnd,
    hasPrev: winStart > 0,
    hasNext: winEnd < fileBytes,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    lines: slice,
  }) + "\n");
}

function emitTimeline(reqId, numBuckets = 64) {
  const t0 = performance.now();
  const bucketsN = Math.max(8, Math.min(128, Number(numBuckets) || 64));
  if (fileBytes === 0) {
    process.stdout.write(JSON.stringify({
      type: "timeline", id: reqId, fileBytes: 0, estimatedLines: 0, elapsedMs: 0, streams: {}, buckets: [],
    }) + "\n");
    return;
  }

  const sampleBytes = 64 * 1024;
  const whole = fileBytes <= bucketsN * sampleBytes;
  const stride = whole ? Math.ceil(fileBytes / bucketsN) : Math.floor(fileBytes / bucketsN);
  const buf = Buffer.allocUnsafe(sampleBytes);
  const buckets = [];
  const streams = { postgres: 0, auth: 0, edge: 0, functions: 0, storage: 0, realtime: 0, other: 0 };
  let totalLines = 0;
  let totalBytes = 0;

  for (let b = 0; b < bucketsN; b++) {
    const off = b * stride;
    if (off >= fileBytes) {
      buckets.push({ offset: fileBytes, total: 0, error: 0, warn: 0, info: 0 });
      continue;
    }
    const want = Math.min(whole ? stride : sampleBytes, sampleBytes, fileBytes - off);
    const got = fs.readSync(fd, buf, 0, want, off);
    let pos = 0;
    if (off > 0) {
      const nl = buf.indexOf(10, 0);
      if (nl >= 0 && nl < got) pos = nl + 1;
    }
    let total = 0, error = 0, warn = 0, info = 0;
    while (pos < got) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0 && off + got < fileBytes) break;
      const end = nl >= 0 && nl < got ? nl : got;
      if (end > pos) {
        const line = buf.subarray(pos, end).toString("utf8");
        const lv = classifyLevel(line);
        const st = classifyStream(line);
        total++;
        if (lv === "error") error++;
        else if (lv === "warn") warn++;
        else info++;
        streams[st] = (streams[st] || 0) + 1;
        totalLines++;
        totalBytes += (end - pos) + 1;
      }
      if (nl < 0) break;
      pos = end + 1;
    }
    buckets.push({ offset: off, total, error, warn, info });
  }

  const estimatedLines = whole
    ? totalLines
    : (totalLines > 0 && totalBytes > 0 ? Math.round(fileBytes / (totalBytes / totalLines)) : 0);

  process.stdout.write(JSON.stringify({
    type: "timeline",
    id: reqId,
    fileBytes,
    estimatedLines,
    exact: whole,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    streams,
    buckets,
  }) + "\n");
}

function emitFilter(reqId, msg) {
  const t0 = performance.now();
  const levelF = String(msg.level || "").toLowerCase();
  const streamF = String(msg.stream || "").toLowerCase();
  const statusF = String(msg.status || "").toLowerCase();
  const query = String(msg.query || "");
  const caseSens = msg.caseSensitive !== false;
  const maxResults = Math.max(1, Math.min(300, Number(msg.maxResults) || 120));
  let cursor = Math.max(0, Math.floor(Number(msg.startOffset) || 0));

  const chunkSize = 512 * 1024;
  const maxScanBytes = 256 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(chunkSize);
  const hits = [];
  let scanned = 0;

  while (cursor < fileBytes && hits.length < maxResults) {
    if (scanned >= maxScanBytes || (performance.now() - t0) > 850) break;
    const want = Math.min(chunkSize, fileBytes - cursor);
    const got = fs.readSync(fd, buf, 0, want, cursor);
    if (got <= 0) break;
    scanned += got;

    let pos = 0;
    if (cursor > 0 && cursor === Number(msg.startOffset || 0)) {
      const prev = Buffer.allocUnsafe(1);
      if (fs.readSync(fd, prev, 0, 1, cursor - 1) === 1 && prev[0] !== 10) {
        const nl = buf.indexOf(10, 0);
        if (nl >= 0 && nl < got) pos = nl + 1;
      }
    }

    let consumed = got;
    while (pos < got && hits.length < maxResults) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0 && cursor + got < fileBytes) { consumed = pos; break; }
      const end = nl >= 0 && nl < got ? nl : got;
      let trim = end;
      if (trim > pos && buf[trim - 1] === 13) trim--;
      if (trim > pos) {
        const line = buf.subarray(pos, Math.min(trim, pos + 12288)).toString("utf8");
        if (matchesFilter(line, levelF, streamF, statusF, query, caseSens)) {
          hits.push({
            offset: cursor + pos,
            length: end - pos,
            lineOffset: cursor + pos,
            lineLength: end - pos,
            raw: line,
          });
          if (hits.length >= maxResults) {
            consumed = nl >= 0 ? end + 1 : got;
            break;
          }
        }
      }
      if (nl < 0) { consumed = got; break; }
      pos = end + 1;
    }
    if (consumed <= 0) consumed = got;
    cursor += consumed;
  }

  process.stdout.write(JSON.stringify({
    type: "filterResults",
    id: reqId,
    method: "stream-filter",
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    bytesVerified: scanned,
    hasMore: cursor < fileBytes,
    nextOffset: cursor,
    hits,
  }) + "\n");
}

function emitExpandLines(reqId, offsets, levelF, streamF, statusF) {
  const t0 = performance.now();
  const seen = new Set();
  const lines = [];
  for (const item of offsets || []) {
    const off = typeof item === "number" ? item : Number(item.lineOffset ?? item.offset ?? 0);
    const full = readFullLineAt(off);
    if (!full || seen.has(full.offset)) continue;
    seen.add(full.offset);
    if ((levelF || streamF || statusF) && !matchesFilter(full.raw, levelF, streamF, statusF, "", true)) {
      continue;
    }
    lines.push({
      offset: typeof item === "object" ? Number(item.offset ?? full.offset) : full.offset,
      length: typeof item === "object" ? Number(item.length ?? full.length) : full.length,
      lineOffset: full.offset,
      lineLength: full.length,
      raw: full.raw,
    });
  }
  process.stdout.write(JSON.stringify({
    type: "expandedLines",
    id: reqId,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    lines,
  }) + "\n");
}

// Startup burst: report size + initial window + timeline in <35ms!
process.stdout.write(JSON.stringify({ type: "opened", fileBytes }) + "\n");
emitWindow(0, 0, 0, 80);
emitTimeline(0, 64);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (rawLine) => {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith("{")) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch (_) { return; }
  const id = Number(msg.id || 0);
  if (msg.cmd === "quit") {
    try { fs.closeSync(fd); } catch (_) {}
    process.exit(0);
  } else if (msg.cmd === "window") {
    emitWindow(id, msg.offset, msg.linesBefore, msg.linesAfter);
  } else if (msg.cmd === "timeline") {
    emitTimeline(id, msg.buckets);
  } else if (msg.cmd === "filter") {
    emitFilter(id, msg);
  } else if (msg.cmd === "expand") {
    emitExpandLines(id, msg.offsets, msg.level || "", msg.stream || "", msg.status || "");
  } else if (msg.cmd === "refresh") {
    try { fileBytes = fs.fstatSync(fd).size; } catch (_) {}
    process.stdout.write(JSON.stringify({ type: "refreshed", id, fileBytes }) + "\n");
  }
});
