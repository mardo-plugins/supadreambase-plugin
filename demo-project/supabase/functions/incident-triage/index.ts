// Supabase Edge Function: incident-triage
// Correlates pinned log evidence + live Postgres catalog diagnostics against
// Dreambase's 17-Point Supabase Launch Checklist and persists a checklist run.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface EvidenceItem {
  service?: string;
  level?: string;
  message?: string;
  raw?: string;
  offset?: number;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";

  let body: { source?: string; evidence?: EvidenceItem[]; fileName?: string; fileBytes?: number } = {};
  try {
    body = await req.json();
  } catch (_) {}

  const evidence = Array.isArray(body.evidence) ? body.evidence : [];
  const admin = createClient(supabaseUrl, serviceKey || anonKey, {
    auth: { persistSession: false },
  });

  // Live Postgres Dreambase Launch Checklist catalog audit via RPC
  const { data: dbDiag } = await admin.rpc("get_launch_checklist_diagnostics");

  const findings: Array<{ id: number; pillar: string; status: string; title: string; detail: string }> = [];
  const blob = evidence.map((e) => `${e.service || ""} ${e.level || ""} ${e.message || ""} ${e.raw || ""}`).join("\n");

  const noRls = Array.isArray(dbDiag?.tables_without_rls) ? dbDiag.tables_without_rls : [];
  const hasRlsErr = /rls_policy_denied|row-level security|42501/i.test(blob);
  findings.push({
    id: 1,
    pillar: "Security",
    status: noRls.length > 0 || hasRlsErr ? "fail" : "pass",
    title: "Ensure RLS is enabled with adequate policies",
    detail: noRls.length > 0
      ? `Missing RLS on: ${noRls.join(", ")}`
      : hasRlsErr
        ? "RLS policy denial detected in pinned incident evidence — audit table policies."
        : `All ${dbDiag?.total_public_tables ?? 0} public tables enforce RLS.`,
  });

  const hasDeadlockOrSlow = /deadlock|statement timeout|40P01|slow/i.test(blob);
  const seqHeavy = Array.isArray(dbDiag?.seq_scan_heavy_tables) ? dbDiag.seq_scan_heavy_tables : [];
  findings.push({
    id: 13,
    pillar: "Performance",
    status: hasDeadlockOrSlow || seqHeavy.length > 0 ? "fail" : "pass",
    title: "Fix slow queries, deadlocks, and missing indexes",
    detail: hasDeadlockOrSlow
      ? "Deadlock or statement timeout detected in evidence — inspect lock ordering and composite indexes."
      : seqHeavy.length > 0
        ? `High sequential scan tables: ${seqHeavy.join(", ")}`
        : "No deadlock signatures or seq-scan hotspots detected.",
  });

  const has5xx = /504|503|502|500|gateway timeout|webhook_timeout/i.test(blob);
  findings.push({
    id: 15,
    pillar: "Monitoring",
    status: has5xx ? "warn" : "pass",
    title: "Enable advanced resource & agent alerts (Dreambase)",
    detail: has5xx
      ? "HTTP 5xx / timeout evidence found — configure Dreambase Observability Triggers for instant alerting."
      : "No 5xx burst detected; connect Dreambase triggers for continuous coverage.",
  });

  const hasStorageErr = /corrupt_etag|storage.*error/i.test(blob);
  findings.push({
    id: 14,
    pillar: "Performance",
    status: hasStorageErr ? "fail" : "pass",
    title: "Plan for disaster recovery (PITR & Storage integrity)",
    detail: hasStorageErr
      ? "Storage ETag / integrity alert found in evidence — verify bucket objects & PITR snapshots."
      : "No storage integrity errors detected in evidence.",
  });

  const passCount = findings.filter((f) => f.status === "pass").length;
  const warnCount = findings.filter((f) => f.status === "warn").length;
  const failCount = findings.filter((f) => f.status === "fail").length;

  await admin.from("launch_checklist_runs").insert({
    source: body.source || "mardo-supabase-logs",
    pass_count: passCount,
    warn_count: warnCount,
    fail_count: failCount,
    findings,
  });

  console.log(JSON.stringify({
    level: failCount > 0 ? "warn" : "info",
    service: "functions",
    msg: `incident-triage evaluated ${evidence.length} events: ${passCount} pass, ${warnCount} warn, ${failCount} fail`,
  }));

  return new Response(
    JSON.stringify({
      ok: true,
      db_diagnostics: dbDiag || null,
      pass_count: passCount,
      warn_count: warnCount,
      fail_count: failCount,
      score: Math.max(0, Math.round((passCount / Math.max(1, findings.length)) * 100)),
      findings,
    }),
    {
      status: 200,
      headers: { ...CORS, "Content-Type": "application/json" },
    }
  );
});
