// Supabase Edge Function: traffic-burst
// Generates real multi-service Supabase activity (Postgres, RLS denial, Storage upload,
// Realtime telemetry insert, and structured Edge Function logs) so `supabase logs --remote`
// captures authentic production-shaped telemetry on demand.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS });
  }

  const startedAt = performance.now();
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";

  let body: { scenario?: string; count?: number; incidentToken?: string } = {};
  try {
    body = await req.json();
  } catch (_) {}

  const scenario = body.scenario || "checkout-incident";
  const count = Math.max(3, Math.min(25, Number(body.count || 8)));
  const randHex = crypto.randomUUID().slice(0, 8);
  const traceId = body.incidentToken || `incident_${scenario.replace(/[^a-z0-9]/gi, "_")}_${randHex}`;

  const adminClient = createClient(supabaseUrl, serviceKey || anonKey, {
    auth: { persistSession: false },
  });
  const callerClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false },
    global: authHeader ? { headers: { Authorization: authHeader } } : undefined,
  });

  const events: Array<Record<string, unknown>> = [];

  console.log(JSON.stringify({
    level: "info",
    service: "functions",
    trace_id: traceId,
    scenario,
    msg: `traffic-burst started (${count} operations) for ${traceId}`,
  }));

  // 1. Real Postgres writes on demo_orders
  const regions = ["us-east-1", "us-west-2", "eu-central-1", "ap-southeast-1"];
  const orderRows = Array.from({ length: count }, (_, i) => ({
    org_id: `org_${1000 + i}`,
    trace_id: traceId,
    status: i === count - 1 ? "timeout_retry" : "confirmed",
    amount_cents: 1900 + i * 450,
    region: regions[i % regions.length],
  }));

  const { data: insertedOrders, error: orderErr } = await adminClient
    .from("demo_orders")
    .insert(orderRows)
    .select("id, org_id, status");

  if (orderErr) {
    console.error(JSON.stringify({
      level: "error",
      service: "postgres",
      trace_id: traceId,
      msg: `Order insert error: ${orderErr.message}`,
    }));
  } else {
    events.push({
      service: "Postgres",
      level: "INFO",
      message: `Inserted ${insertedOrders?.length ?? 0} demo_orders rows for ${traceId}`,
    });
  }

  // 2. Deliberate RLS policy test using callerClient (triggers real PostgREST/RLS denial log!)
  const { error: rlsErr } = await callerClient.from("demo_orders").insert({
    org_id: "org_99148203_denied",
    trace_id: traceId,
    status: "blocked",
    amount_cents: 999900,
    region: "us-east-1",
  });

  if (rlsErr) {
    console.error(JSON.stringify({
      level: "error",
      service: "postgres",
      trace_id: traceId,
      code: rlsErr.code,
      msg: `ALERT rls_policy_denied_org_99148203 trace=${traceId} (${rlsErr.message})`,
    }));
    events.push({
      service: "Postgres",
      level: "ERROR",
      message: `RLS policy denied write for org_99148203_denied (${rlsErr.code || "42501"})`,
    });
  }

  // 3. Real Storage artifact write in `incident-artifacts`
  const storagePath = `bursts/${traceId}.ndjson`;
  const ndjsonLines = [
    JSON.stringify({
      id: crypto.randomUUID(),
      timestamp: Date.now() * 1000,
      stream: "function_logs",
      event_message: `traffic-burst executed scenario=${scenario} trace=${traceId}`,
      metadata: [{ level: "info", trace_id: traceId, count }],
    }),
    JSON.stringify({
      id: crypto.randomUUID(),
      timestamp: (Date.now() + 2) * 1000,
      stream: "postgres_logs",
      event_message: `ALERT deadlock_tx_${randHex}_orders_lock trace=${traceId} statement timeout on public.demo_orders`,
      metadata: [{ severity: "ERROR", trace_id: traceId, sql_state_code: "40P01" }],
    }),
    JSON.stringify({
      id: crypto.randomUUID(),
      timestamp: (Date.now() + 5) * 1000,
      stream: "edge_logs",
      event_message: `POST | 504 | 198.51.100.42 | cf_ray_${randHex}-DFW | /functions/v1/traffic-burst?trace=${traceId}`,
      metadata: [{ response: [{ status_code: 504, origin_time: 1840 }], trace_id: traceId }],
    }),
  ].join("\n") + "\n";

  const { error: storageErr } = await adminClient.storage
    .from("incident-artifacts")
    .upload(storagePath, new Blob([ndjsonLines], { type: "application/x-ndjson" }), {
      upsert: true,
      contentType: "application/x-ndjson",
    });

  if (storageErr) {
    console.warn(JSON.stringify({
      level: "warn",
      service: "storage",
      trace_id: traceId,
      msg: `Storage upload warning: ${storageErr.message}`,
    }));
  } else {
    events.push({
      service: "Storage",
      level: "INFO",
      message: `Uploaded burst NDJSON snapshot to incident-artifacts/${storagePath}`,
    });
  }

  // 4. Insert live telemetry events (fires Supabase Realtime to Web Hub & Mardo!)
  const elapsedMs = Math.round(performance.now() - startedAt);
  const telemetryRows = [
    {
      trace_id: traceId,
      service: "Postgres",
      level: "ERROR",
      message: `ALERT deadlock_tx_${randHex}_orders_lock — lock timeout on public.demo_orders (${traceId})`,
      latency_ms: 1420,
      metadata: { scenario, sql_state_code: "40P01", rls_triggered: Boolean(rlsErr) },
    },
    {
      trace_id: traceId,
      service: "API",
      level: "WARN",
      message: `HTTP 504 upstream gateway retry during ${scenario} (${traceId})`,
      latency_ms: elapsedMs,
      metadata: { status_code: 504, cf_ray: `cf_ray_${randHex}-DFW` },
    },
    {
      trace_id: traceId,
      service: "Edge",
      level: "INFO",
      message: `traffic-burst completed ${count} DB writes + Storage snapshot in ${elapsedMs}ms`,
      latency_ms: elapsedMs,
      metadata: { storage_path: storagePath, scenario },
    },
  ];

  await adminClient.from("demo_telemetry").insert(telemetryRows);

  console.error(JSON.stringify({
    level: "error",
    service: "functions",
    trace_id: traceId,
    msg: `Simulated incident sentinel ${traceId} — HTTP 504 & deadlock_tx_${randHex}_orders_lock recorded`,
  }));

  return new Response(
    JSON.stringify({
      ok: true,
      trace_id: traceId,
      scenario,
      elapsed_ms: elapsedMs,
      orders_inserted: insertedOrders?.length ?? 0,
      rls_denied_verified: Boolean(rlsErr),
      storage_path: storageErr ? null : storagePath,
      events,
    }),
    {
      status: 200,
      headers: { ...CORS, "Content-Type": "application/json" },
    }
  );
});
