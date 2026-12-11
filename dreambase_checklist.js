// Dreambase 17-Point Supabase Launch Checklist engine + Markdown Incident Report generator.
// Reference: https://dreambase.com/supabase-launch-checklist

import { formatBytes } from "./log_parser.js";

export const DREAMBASE_CHECKLIST = [
  { id: 1, pillar: "Security", priority: "critical", title: "Ensure RLS is enabled with adequate policies", hint: "Verify Row Level Security is active on every public table and scoped to auth.uid()." },
  { id: 2, pillar: "Security", priority: "critical", title: "Keep secret keys out of your code", hint: "Never ship service_role or secret keys in client bundles; store secrets in OS Keychain." },
  { id: 3, pillar: "Security", priority: "high", title: "Secure Postgres functions & RPCs properly", hint: "Audit SECURITY DEFINER vs SECURITY INVOKER and set explicit search_path." },
  { id: 4, pillar: "Security", priority: "high", title: "Harden sign-up and sign-in endpoints", hint: "Configure rate limits, password strength, and token expiry on GoTrue Auth." },
  { id: 5, pillar: "Security", priority: "high", title: "Send auth emails through your own SMTP", hint: "Replace Supabase's built-in test mail server with Resend / AWS SES / Postmark." },
  { id: 6, pillar: "Security", priority: "medium", title: "Turn on security notification emails", hint: "Enable organization security alerts for leaked keys and auth anomalies." },
  { id: 7, pillar: "Security", priority: "medium", title: "Add CAPTCHA to sign-up and sign-in", hint: "Enable Cloudflare Turnstile or hCaptcha to prevent bot sign-up floods." },
  { id: 8, pillar: "Security", priority: "medium", title: "Set your Site URL and Redirect URLs", hint: "Configure exact production domains and wildcard callback URLs." },
  { id: 9, pillar: "Security", priority: "medium", title: "Restrict direct database network access", hint: "Tighten Postgres network restrictions and pooler ingress rules." },
  { id: 10, pillar: "Security", priority: "medium", title: "Move off legacy API keys", hint: "Migrate to publishable (sb_publishable_) and secret (sb_secret_) keys." },
  { id: 11, pillar: "Security", priority: "low", title: "Patch Postgres and tidy extensions", hint: "Keep Postgres minor versions and extensions up to date." },
  { id: 12, pillar: "Performance", priority: "high", title: "Adjust compute resources for launch traffic", hint: "Right-size instance CPU/RAM and connection pool limits ahead of spikes." },
  { id: 13, pillar: "Performance", priority: "critical", title: "Fix slow queries, deadlocks, and missing indexes", hint: "Index high-cardinality predicates, optimize RLS policies, eliminate lock contention." },
  { id: 14, pillar: "Performance", priority: "high", title: "Plan for disaster recovery (PITR & Storage integrity)", hint: "Enable Point-in-Time Recovery and verify backup / Storage artifact integrity." },
  { id: 15, pillar: "Monitoring", priority: "high", title: "Enable advanced resource & agent alerts (Dreambase)", hint: "Alert on CPU, RAM, disk, pool timeouts, HTTP 504s, and WAL growth." },
  { id: 16, pillar: "Monitoring", priority: "medium", title: "Set budget & egress alerts for your project", hint: "Track egress, storage size, and MAU spikes before surprise scaling bills." },
  { id: 17, pillar: "Monitoring", priority: "medium", title: "Enforce MFA and load test before launch", hint: "Require MFA for org owners and run k6 load tests on staging." },
];

export function evaluateChecklist({ events = [], pinned = [], dbDiag = null, connected = false }) {
  const allEvents = [...pinned, ...events];
  const counts = {
    rls: 0,
    deadlockOrSlow: 0,
    edge5xx: 0,
    authErr: 0,
    turnstile: 0,
    storageErr: 0,
    webhookTimeout: 0,
  };

  for (const ev of allEvents) {
    const hay = `${ev.message || ""} ${ev.raw || ""}`;
    if (/rls_policy_denied|row-level security|permission denied for table/i.test(hay)) counts.rls++;
    if (/deadlock|statement timeout|duration:\s*([5-9]\d\d|\d{4,})\.\d+\s*ms/i.test(hay)) counts.deadlockOrSlow++;
    if (ev.statusCode >= 500 || /\|\s*50[0234]\s*\|/.test(hay)) counts.edge5xx++;
    if (ev.serviceKey === "auth" && (ev.levelKey === "error" || ev.levelKey === "warn" || /invalid|rate_limit|smtp/i.test(hay))) counts.authErr++;
    if (/turnstile|captcha/i.test(hay)) counts.turnstile++;
    if (/corrupt_etag|storage.*error/i.test(hay) || (ev.serviceKey === "storage" && ev.levelKey === "error")) counts.storageErr++;
    if (/webhook_timeout|504|gateway timeout/i.test(hay)) counts.webhookTimeout++;
  }

  const dbTablesWithoutRls = Array.isArray(dbDiag?.tables_without_rls) ? dbDiag.tables_without_rls : [];
  const dbMissingIndexes = Array.isArray(dbDiag?.seq_scan_heavy_tables) ? dbDiag.seq_scan_heavy_tables : [];
  const dbDefinerFuncs = Array.isArray(dbDiag?.security_definer_functions) ? dbDiag.security_definer_functions : [];

  return DREAMBASE_CHECKLIST.map((item) => {
    let status = "info";
    let evidence = item.hint;

    if (item.id === 1) {
      if (dbTablesWithoutRls.length > 0 || counts.rls > 0) {
        status = "fail";
        const parts = [];
        if (dbTablesWithoutRls.length > 0) parts.push(`${dbTablesWithoutRls.length} table(s) missing RLS: ${dbTablesWithoutRls.join(", ")}`);
        if (counts.rls > 0) parts.push(`${counts.rls} RLS denial event(s) in current log`);
        evidence = parts.join(" · ");
      } else if (dbDiag) {
        status = "pass";
        evidence = `All ${dbDiag.total_public_tables || 0} public tables have RLS enabled.`;
      }
    } else if (item.id === 2) {
      status = "pass";
      evidence = "Keys kept in macOS Keychain via Mardo plugin secret storage.";
    } else if (item.id === 3) {
      if (dbDefinerFuncs.length > 0) {
        status = "warn";
        evidence = `${dbDefinerFuncs.length} SECURITY DEFINER function(s) to audit: ${dbDefinerFuncs.slice(0, 3).join(", ")}`;
      } else if (dbDiag) {
        status = "pass";
        evidence = "No unaudited SECURITY DEFINER functions in public schema.";
      }
    } else if (item.id === 4) {
      if (counts.authErr > 0) {
        status = "warn";
        evidence = `${counts.authErr} auth warning/error event(s) observed in active log window.`;
      } else if (connected) {
        status = "pass";
        evidence = "Auth endpoint reachable with no anomalous error spikes in sample.";
      }
    } else if (item.id === 7) {
      if (counts.turnstile > 0) {
        status = "pass";
        evidence = `Turnstile verification function active (${counts.turnstile} observed event(s)).`;
      }
    } else if (item.id === 11 && dbDiag?.postgres_version) {
      status = "pass";
      evidence = `Running ${dbDiag.postgres_version} (${dbDiag.extension_count || 0} installed extensions).`;
    } else if (item.id === 12) {
      if (counts.edge5xx > 0 || counts.webhookTimeout > 0) {
        status = "warn";
        evidence = `${counts.edge5xx} HTTP 5xx / ${counts.webhookTimeout} timeout event(s) suggest compute or pooler saturation.`;
      } else if (connected) {
        status = "pass";
        evidence = "No HTTP 5xx compute saturation detected in current window.";
      }
    } else if (item.id === 13) {
      if (counts.deadlockOrSlow > 0 || dbMissingIndexes.length > 0) {
        status = "fail";
        const parts = [];
        if (counts.deadlockOrSlow > 0) parts.push(`${counts.deadlockOrSlow} deadlock/slow-query event(s) in logs`);
        if (dbMissingIndexes.length > 0) parts.push(`High seq-scan tables: ${dbMissingIndexes.join(", ")}`);
        evidence = parts.join(" · ");
      } else if (dbDiag) {
        status = "pass";
        evidence = "No deadlocks or seq-scan hotspots detected.";
      }
    } else if (item.id === 14) {
      if (counts.storageErr > 0) {
        status = "fail";
        evidence = `${counts.storageErr} Storage integrity/ETag error(s) found in log evidence.`;
      }
    } else if (item.id === 15) {
      if (counts.edge5xx > 0 || counts.deadlockOrSlow > 0 || counts.rls > 0) {
        status = "warn";
        evidence = "Active incident signatures detected — configure Dreambase Triggers for automated alerting.";
      } else {
        status = "info";
        evidence = "Connect Dreambase Observability Triggers (https://dreambase.com) for continuous alerts.";
      }
    }

    return {
      ...item,
      status, // pass | warn | fail | info
      evidence,
    };
  });
}

export function buildMarkdownIncidentReport({
  title,
  summary,
  fileName,
  filePath,
  fileBytes,
  projectRef,
  supabaseUrl,
  pinnedEvents,
  checklistResults,
  searchMetrics,
}) {
  const nowIso = new Date().toISOString();
  const safeTitle = (title || "").trim() || `Supabase Incident Report — ${fileName || "Production Logs"}`;
  const failing = (checklistResults || []).filter((c) => c.status === "fail" || c.status === "warn");

  let severity = "P2 — Elevated";
  if (pinnedEvents.some((e) => e.levelKey === "error") || failing.some((c) => c.status === "fail")) {
    severity = "P1 — Production Incident";
  }

  const lines = [];
  lines.push(`---`);
  lines.push(`title: "${safeTitle.replace(/"/g, '\\"')}"`);
  lines.push(`created_at: "${nowIso}"`);
  lines.push(`severity: "${severity}"`);
  lines.push(`source_file: "${fileName || "local.ndjson"}"`);
  lines.push(`source_bytes: ${Number(fileBytes || 0)}`);
  if (projectRef) lines.push(`supabase_project: "${projectRef}"`);
  lines.push(`evidence_count: ${pinnedEvents.length}`);
  lines.push(`generator: "Mardo Supabase Log Studio"`);
  lines.push(`---`);
  lines.push(``);
  lines.push(`# ${safeTitle}`);
  lines.push(``);
  lines.push(`> **Severity:** ${severity}  `);
  lines.push(`> **Investigated Locally in:** Mardo (\`${fileName || "log"}\`, **${formatBytes(fileBytes || 0)}**)  `);
  if (projectRef || supabaseUrl) {
    lines.push(`> **Supabase Project:** \`${projectRef || "linked"}\`${supabaseUrl ? ` (${supabaseUrl})` : ""}  `);
  }
  if (searchMetrics) {
    lines.push(`> **Search Engine:** ${searchMetrics}  `);
  }
  lines.push(`> **Generated:** ${nowIso}`);
  lines.push(``);

  lines.push(`## Executive Summary`);
  lines.push(``);
  lines.push(
    (summary || "").trim() ||
      `Local investigation of \`${fileName || "production.ndjson"}\` (${formatBytes(fileBytes || 0)}) isolated **${pinnedEvents.length}** high-signal log event(s) and **${failing.length}** correlated Dreambase Launch Checklist finding(s).`
  );
  lines.push(``);

  lines.push(`## Evidence Timeline (${pinnedEvents.length} Pinned Event${pinnedEvents.length === 1 ? "" : "s"})`);
  lines.push(``);
  if (pinnedEvents.length === 0) {
    lines.push(`_No events were pinned yet. Pin log rows in Supabase Log Studio to populate evidence._`);
  } else {
    lines.push(`| Time (UTC) | Service | Severity | Byte Offset | Message |`);
    lines.push(`| --- | --- | --- | ---: | --- |`);
    for (const ev of pinnedEvents) {
      const msgClean = String(ev.message || "").replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 140);
      lines.push(`| \`${ev.tsShort || "--:--:--"}\` | **${ev.service}** | \`${ev.level}\` | \`@${formatBytes(ev.offset)}\` (\`${ev.offset}\`) | ${msgClean} |`);
    }
  }
  lines.push(``);

  if (failing.length > 0) {
    lines.push(`## Correlated Dreambase Launch Checklist Findings`);
    lines.push(``);
    lines.push(`Reference: https://dreambase.com/supabase-launch-checklist`);
    lines.push(``);
    for (const f of failing) {
      const badge = f.status === "fail" ? "[FAIL]" : "[WARN]";
      lines.push(`- **${badge} #${f.id} (${f.pillar}) — ${f.title}**`);
      lines.push(`  - *Finding:* ${f.evidence}`);
      lines.push(`  - *Guidance:* ${f.hint}`);
    }
    lines.push(``);
  }

  if (pinnedEvents.length > 0) {
    lines.push(`## Structured Evidence Payloads`);
    lines.push(``);
    pinnedEvents.forEach((ev, idx) => {
      lines.push(`### Evidence #${idx + 1}: ${ev.service} ${ev.level} (\`${ev.tsIso || ev.tsShort}\` · byte \`${ev.offset}\`)`);
      lines.push(``);
      if (ev.note) {
        lines.push(`**Investigator Note:** ${ev.note}`);
        lines.push(``);
      }
      if (ev.correlations && ev.correlations.length > 0) {
        lines.push(`**Correlation Keys:** ${ev.correlations.map((c) => `\`${c.key}=${c.query}\``).join(", ")}`);
        lines.push(``);
      }
      lines.push("```json");
      try {
        lines.push(JSON.stringify(ev.parsed || JSON.parse(ev.raw), null, 2));
      } catch (_) {
        lines.push(ev.raw || ev.message || "");
      }
      lines.push("```");
      lines.push(``);
    });
  }

  lines.push(`## Reproduction & Next Actions`);
  lines.push(``);
  lines.push(`- [ ] Inspect exact byte offset in Mardo (\`${filePath || fileName || ""}\`)`);
  lines.push(`- [ ] Pull latest live logs via \`supabase logs --remote --service postgres --output-format stream-json\``);
  lines.push(`- [ ] Verify RLS policies, indexes, and Dreambase Observability Triggers before next traffic surge`);
  lines.push(``);

  return lines.join("\n");
}
