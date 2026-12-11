#!/usr/bin/env node
/**
 * Generates real traffic on your hosted Supabase project (Auth + Database + Storage +
 * Edge Functions + Realtime), pulls the real NDJSON logs via `supabase logs --remote`,
 * and optionally extrapolates those real logs into a multi-GiB NDJSON file with your
 * live incident trace planted deep inside for Mardo's 50 GiB demo!
 *
 * Usage:
 *   node scripts/generate-and-extrapolate.mjs --bursts 5 --pull
 *   node scripts/generate-and-extrapolate.mjs --bursts 5 --pull --extrapolate-gib 50 --out ../live-supabase-50g.ndjson
 *   node scripts/generate-and-extrapolate.mjs --extrapolate-mib 128 --seed-file ../supabase-logs-50g.control.ndjson --out ../demo-128m.ndjson
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const args = {
    bursts: 4,
    pull: false,
    extrapolateGib: 0,
    extrapolateMib: 0,
    out: path.resolve(ROOT, "..", "live-supabase-logs.ndjson"),
    seedFile: null,
    since: "30m",
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--bursts" && argv[i + 1]) args.bursts = Number(argv[++i]);
    else if (a === "--pull") args.pull = true;
    else if (a === "--extrapolate-gib" && argv[i + 1]) args.extrapolateGib = Number(argv[++i]);
    else if (a === "--extrapolate-mib" && argv[i + 1]) args.extrapolateMib = Number(argv[++i]);
    else if (a === "--out" && argv[i + 1]) args.out = path.resolve(process.cwd(), argv[++i]);
    else if (a === "--seed-file" && argv[i + 1]) args.seedFile = path.resolve(process.cwd(), argv[++i]);
    else if (a === "--since" && argv[i + 1]) args.since = argv[++i];
  }
  return args;
}

function loadEnv() {
  const env = {
    projectRef: process.env.SUPABASE_PROJECT_REF || "",
    url: process.env.SUPABASE_URL || "",
    anonKey: process.env.SUPABASE_ANON_KEY || "",
  };
  const envPath = path.join(ROOT, ".env.local");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const val = m[2].replace(/^['"]|['"]$/g, "");
      if (m[1] === "SUPABASE_PROJECT_REF" && !env.projectRef) env.projectRef = val;
      if (m[1] === "SUPABASE_URL" && !env.url) env.url = val;
      if (m[1] === "SUPABASE_ANON_KEY" && !env.anonKey) env.anonKey = val;
    }
  }
  return env;
}

async function triggerLiveTraffic(env, bursts) {
  if (!env.url || !env.anonKey) {
    console.log("Skipping live traffic (no SUPABASE_URL / SUPABASE_ANON_KEY in .env.local).");
    return [];
  }
  const traces = [];
  const scenarios = [
    "checkout-deadlock",
    "rls-tenant-audit",
    "webhook-504-spike",
    "storage-invoice-sync",
  ];

  // Try creating/signing into a demo investigator account to generate real auth_logs too
  let accessToken = env.anonKey;
  const demoEmail = `investigator+${env.projectRef || "demo"}@mardo.app`;
  const demoPass = "MardoBuilderDay2026!";
  try {
    const signIn = await fetch(`${env.url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: env.anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email: demoEmail, password: demoPass }),
    });
    if (signIn.ok) {
      const j = await signIn.json();
      if (j.access_token) accessToken = j.access_token;
    } else {
      const signUp = await fetch(`${env.url}/auth/v1/signup`, {
        method: "POST",
        headers: { apikey: env.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email: demoEmail, password: demoPass }),
      });
      if (signUp.ok) {
        const j = await signUp.json();
        if (j.access_token) accessToken = j.access_token;
      }
    }
  } catch (e) {
    console.warn("Auth probe note:", e.message);
  }

  console.log(`Triggering ${bursts} real multi-service traffic bursts against ${env.url}...`);
  for (let i = 0; i < bursts; i++) {
    const scenario = scenarios[i % scenarios.length];
    const resp = await fetch(`${env.url}/functions/v1/traffic-burst`, {
      method: "POST",
      headers: {
        apikey: env.anonKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ scenario, count: 6 + (i % 5) }),
    });
    const text = await resp.text();
    try {
      const data = JSON.parse(text);
      if (data.trace_id) {
        traces.push(data);
        console.log(`  [${i + 1}/${bursts}] ${scenario} -> trace_id=${data.trace_id} (${data.elapsed_ms}ms, orders=${data.orders_inserted}, rls_denied=${data.rls_denied_verified})`);
      } else {
        console.log(`  [${i + 1}/${bursts}] HTTP ${resp.status}:`, text.slice(0, 140));
      }
    } catch (_) {
      console.log(`  [${i + 1}/${bursts}] HTTP ${resp.status}:`, text.slice(0, 140));
    }
  }

  // Run server-side incident-triage Edge Function once so launch_checklist_runs is populated
  try {
    const triage = await fetch(`${env.url}/functions/v1/incident-triage`, {
      method: "POST",
      headers: {
        apikey: env.anonKey,
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        source: "live-traffic-generator",
        evidence: traces.map((t) => ({
          service: "Postgres",
          level: "ERROR",
          message: `ALERT deadlock_tx_orders_lock & rls_policy_denied (${t.trace_id})`,
        })),
      }),
    });
    if (triage.ok) {
      const tj = await triage.json();
      console.log(`  Edge Function incident-triage score=${tj.score}% (pass=${tj.pass_count}, warn=${tj.warn_count}, fail=${tj.fail_count})`);
    }
  } catch (_) {}

  return traces;
}

function pullRealSupabaseLogs(env, since, outPath) {
  if (!env.projectRef) {
    console.log("Skipping CLI pull (no SUPABASE_PROJECT_REF).");
    return 0;
  }
  const services = ["postgres", "auth", "edge", "functions", "storage", "realtime"];
  const allLines = [];
  console.log(`Pulling real remote NDJSON logs from project ${env.projectRef} (--since ${since})...`);
  for (const svc of services) {
    try {
      const raw = execFileSync(
        "supabase",
        [
          "logs",
          "--remote",
          "--project-ref",
          env.projectRef,
          "--service",
          svc,
          "--since",
          since,
          "--limit",
          "500",
          "--output-format",
          "stream-json",
        ],
        { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }
      );
      let count = 0;
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        // Normalize stream field if CLI omits it
        try {
          const obj = JSON.parse(trimmed);
          if (!obj.stream) obj.stream = `${svc}_logs`;
          allLines.push(JSON.stringify(obj));
          count++;
        } catch (_) {
          allLines.push(trimmed);
          count++;
        }
      }
      console.log(`  ${svc}: ${count} real log lines`);
    } catch (err) {
      console.log(`  ${svc}: skipped (${(err.stderr || err.message || "").toString().split("\n")[0].slice(0, 90)})`);
    }
  }
  if (allLines.length > 0) {
    // Sort chronologically if timestamps exist
    allLines.sort((a, b) => {
      try {
        const ta = Number(JSON.parse(a).timestamp || 0);
        const tb = Number(JSON.parse(b).timestamp || 0);
        return ta - tb;
      } catch (_) {
        return 0;
      }
    });
    fs.writeFileSync(outPath, allLines.join("\n") + "\n", "utf8");
    console.log(`Saved ${allLines.length} real Supabase log lines -> ${outPath}`);
  }
  return allLines.length;
}

function extrapolateLogs(seedLines, targetBytes, outPath, projectRef, plantedTraces) {
  if (!seedLines || seedLines.length === 0) {
    throw new Error("No seed log lines available to extrapolate.");
  }
  console.log(`Extrapolating ${seedLines.length} seed lines -> ${(targetBytes / (1024 ** 3)).toFixed(2)} GiB (${outPath})...`);
  const t0 = performance.now();

  // Build a ~4 MiB high-throughput block pool from real seed lines with unique IDs & advancing timestamps
  const parsedSeeds = seedLines.map((l) => {
    try { return JSON.parse(l); } catch (_) { return { timestamp: Date.now() * 1000, stream: "app_logs", event_message: l }; }
  });

  const fd = fs.openSync(outPath, "w");
  const plantedManifest = [];
  const plantTargets = [
    { frac: 0.05, kind: "early_auth_spike", needle: plantedTraces[0]?.trace_id || `live_auth_spike_${projectRef || "demo"}_01` },
    { frac: 0.37, kind: "postgres_deadlock", needle: plantedTraces[1]?.trace_id || `deadlock_tx_live_${projectRef || "demo"}_orders` },
    { frac: 0.62, kind: "rls_policy_denied", needle: `rls_policy_denied_${projectRef || "demo"}_org_99148203` },
    { frac: 0.87, kind: "storage_corrupt_etag", needle: `corrupt_etag_bucket_invoices_${projectRef || "demo"}` },
    { frac: 0.995, kind: "near_eof_504_timeout", needle: plantedTraces[2]?.trace_id || `webhook_timeout_504_${projectRef || "demo"}_eof` },
  ];
  let nextPlant = 0;

  let written = 0;
  let lineCount = 0;
  let tsCursor = (Date.now() - 3600_000) * 1000; // start 1h ago in microseconds
  const CHUNK_TARGET = 4 * 1024 * 1024;
  let seedIdx = 0;
  let lastLogSec = 0;

  while (written < targetBytes) {
    const parts = [];
    let chunkBytes = 0;

    while (chunkBytes < CHUNK_TARGET && written + chunkBytes < targetBytes) {
      // Plant a real incident needle at exact target byte fractions
      if (nextPlant < plantTargets.length && (written + chunkBytes) >= targetBytes * plantTargets[nextPlant].frac) {
        const p = plantTargets[nextPlant++];
        const event = {
          id: crypto.randomUUID(),
          timestamp: tsCursor,
          stream: p.kind.includes("storage") ? "storage_logs" : (p.kind.includes("504") ? "edge_logs" : "postgres_logs"),
          event_message: `ALERT ${p.needle} observed on Supabase project ${projectRef || "local"} (${p.kind})`,
          metadata: [{ severity: "ERROR", project_ref: projectRef || "local", incident_kind: p.kind, planted_from_live: true }],
        };
        const lineStr = JSON.stringify(event) + "\n";
        const lineOff = written + chunkBytes;
        plantedManifest.push({ ...p, byteOffset: lineOff, lineNumber: lineCount + 1 });
        parts.push(lineStr);
        chunkBytes += Buffer.byteLength(lineStr);
        lineCount++;
        tsCursor += 250;
        continue;
      }

      const base = parsedSeeds[seedIdx++ % parsedSeeds.length];
      // Fast mutation of UUID/timestamp while preserving authentic Supabase schema & fields
      const cloned = {
        ...base,
        id: crypto.randomUUID(),
        timestamp: tsCursor,
      };
      const lineStr = JSON.stringify(cloned) + "\n";
      parts.push(lineStr);
      chunkBytes += Buffer.byteLength(lineStr);
      lineCount++;
      tsCursor += 42;
    }

    const buf = Buffer.from(parts.join(""), "utf8");
    fs.writeSync(fd, buf);
    written += buf.length;

    const elapsed = (performance.now() - t0) / 1000;
    if (elapsed - lastLogSec >= 2) {
      lastLogSec = elapsed;
      const pct = ((written / targetBytes) * 100).toFixed(1);
      const mibPerSec = (written / (1024 * 1024) / elapsed).toFixed(0);
      process.stdout.write(`\r  ${pct}% (${(written / (1024 ** 3)).toFixed(2)} GiB) @ ${mibPerSec} MiB/s`);
    }
  }

  fs.closeSync(fd);
  const totalSec = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(`\nWrote ${(written / (1024 ** 3)).toFixed(2)} GiB (${lineCount.toLocaleString()} lines) in ${totalSec}s -> ${outPath}`);

  const manifestPath = outPath.replace(/\.ndjson$/i, ".manifest.tsv");
  const tsv = [
    "kind\tneedle\tbyte_offset\tline_number",
    ...plantedManifest.map((m) => `${m.kind}\t${m.needle}\t${m.byteOffset}\t${m.lineNumber}`),
  ].join("\n") + "\n";
  fs.writeFileSync(manifestPath, tsv, "utf8");
  console.log(`Saved incident manifest -> ${manifestPath}`);
}

async function main() {
  const args = parseArgs(process.argv);
  const env = loadEnv();
  const realOut = path.resolve(ROOT, "..", `supabase-${env.projectRef || "live"}-real.ndjson`);

  const traces = args.bursts > 0 ? await triggerLiveTraffic(env, args.bursts) : [];

  let seedLines = [];
  if (args.pull) {
    const pulled = pullRealSupabaseLogs(env, args.since, realOut);
    if (pulled > 0) {
      seedLines = fs.readFileSync(realOut, "utf8").split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    }
  }

  const targetBytes =
    args.extrapolateGib > 0
      ? Math.floor(args.extrapolateGib * 1024 * 1024 * 1024)
      : args.extrapolateMib > 0
        ? Math.floor(args.extrapolateMib * 1024 * 1024)
        : 0;

  if (targetBytes > 0) {
    if (seedLines.length === 0) {
      const fallback = args.seedFile || path.resolve(ROOT, "..", "supabase-logs-50g.control.ndjson");
      if (fs.existsSync(fallback)) {
        // Read first 500 lines as realistic seed
        const fd = fs.openSync(fallback, "r");
        const buf = Buffer.alloc(512 * 1024);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        seedLines = buf.subarray(0, n).toString("utf8").split(/\r?\n/).filter((l) => l.trim().startsWith("{")).slice(0, 400);
      }
    }
    extrapolateLogs(seedLines, targetBytes, args.out, env.projectRef, traces);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
