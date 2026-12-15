// Official Supabase CLI + REST API + Dreambase connector for Mardo Plugin API v1.
// Supports:
//  - Auto-discovery from `.env.local`, `supabase/.temp/project-ref`, and `supabase projects list`
//  - Official NDJSON log pull (`supabase logs --remote --output-format stream-json`)
//  - Real Supabase Auth, Postgres DB (RLS), Storage (`incident-artifacts`), Edge Functions
//    (`traffic-burst`, `incident-triage`), and Live Telemetry / Incident Reports sync!

export function createSupabaseClient({ mardo, settings }) {
  const conn = {
    cliAvailable: false,
    cliLoggedIn: false,
    projects: [],
    projectRef: "",
    supabaseUrl: "",
    anonKey: "",
    serviceKey: "",
    accessToken: "",
    authEmail: "",
    authUserId: "",
    detectedFrom: "",
    dbDiagnostics: null,
    lastError: "",
  };

  function getAuthHeaders(useService = false) {
    const key = (useService && conn.serviceKey) ? conn.serviceKey : conn.anonKey;
    const bearer = (useService && conn.serviceKey)
      ? conn.serviceKey
      : (conn.accessToken || (String(conn.anonKey || "").startsWith("eyJ") ? conn.anonKey : ""));
    const hdrs = {
      apikey: key,
      "Content-Type": "application/json",
    };
    if (bearer) hdrs.Authorization = `Bearer ${bearer}`;
    return hdrs;
  }

  async function runShell(cmd, cwd = "/", timeoutMs = 15000) {
    try {
      return await mardo.exec({
        mode: "run",
        program: "/bin/sh",
        args: ["-c", cmd],
        cwd: cwd || "/",
        timeoutMs,
      });
    } catch (_) {
      return false;
    }
  }

  function parseDotEnv(text) {
    const out = {};
    for (const line of String(text || "").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      out[m[1]] = m[2].replace(/^['"]|['"]$/g, "").trim();
    }
    return out;
  }

  async function discoverLocalConfig(hintDirs = []) {
    const candidates = [];
    for (const d of hintDirs) {
      if (!d) continue;
      candidates.push(d);
      candidates.push(`${d}/demo-project`);
      const slash = d.lastIndexOf("/");
      if (slash > 0) candidates.push(d.slice(0, slash));
    }

    const seen = new Set();
    for (const dir of candidates) {
      if (!dir || seen.has(dir)) continue;
      seen.add(dir);
      const res = await runShell(
        `if [ -d ${shellQuote(dir)} ]; then cd ${shellQuote(dir)} && for f in ".env.local" ".env"; do if [ -f "$f" ]; then cat "$f"; echo "___SPLIT___"; fi; done; if [ -f "supabase/.temp/project-ref" ]; then echo "REF=$(cat supabase/.temp/project-ref)"; fi; fi`,
        "/",
        3000
      );
      if (!res || res.code !== 0 || !res.stdout) continue;
      const env = parseDotEnv(res.stdout);
      const refM = res.stdout.match(/REF=([a-z0-9]+)/i);
      const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "";
      const anon = env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || "";
      const ref = env.SUPABASE_PROJECT_REF || (refM ? refM[1] : "") || (url.match(/https:\/\/([a-z0-9]+)\.supabase\.co/i)?.[1] || "");
      if (url || ref || anon) {
        return { url, anon, ref, source: dir };
      }
    }
    return null;
  }

  function parseCliJson(stdout) {
    if (!stdout) return null;
    const lines = String(stdout).split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const t = lines[i].trim();
      if (t.startsWith("{") || t.startsWith("[")) {
        try { return JSON.parse(t); } catch (_) {}
      }
    }
    try { return JSON.parse(stdout); } catch (_) { return null; }
  }

  async function detectConnection(hintDirs = []) {
    conn.lastError = "";
    // 1. Settings take priority if explicitly provided
    conn.supabaseUrl = String(settings.supabaseUrl || "").trim().replace(/\/$/, "");
    conn.projectRef = String(settings.supabaseProjectRef || "").trim();
    conn.anonKey = String(settings.supabaseAnonKey || "").trim();
    conn.serviceKey = String(settings.supabaseServiceKey || "").trim();
    conn.detectedFrom = conn.supabaseUrl ? "Plugin Settings" : "";

    // 2. Auto-detect local `.env.local` / `supabase/.temp/project-ref`
    const local = await discoverLocalConfig(hintDirs);
    if (local) {
      if (!conn.supabaseUrl && local.url) conn.supabaseUrl = local.url.replace(/\/$/, "");
      if (!conn.projectRef && local.ref) conn.projectRef = local.ref;
      if (!conn.anonKey && local.anon) conn.anonKey = local.anon;
      if (!conn.detectedFrom) conn.detectedFrom = local.source;
    }

    // 3. Check official Supabase CLI & hosted projects list (CLI 3.6+ returns {projects:[...]})
    const ver = await runShell("PATH=\"/opt/homebrew/bin:/usr/local/bin:$PATH\" supabase --version", "/", 4000);
    conn.cliAvailable = Boolean(ver && ver.code === 0);

    if (conn.cliAvailable) {
      const listRes = await runShell(
        "PATH=\"/opt/homebrew/bin:/usr/local/bin:$PATH\" supabase projects list --output-format json",
        "/",
        10000
      );
      if (listRes && listRes.code === 0 && listRes.stdout) {
        const parsed = parseCliJson(listRes.stdout);
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.projects) ? parsed.projects : null);
        if (list) {
          conn.cliLoggedIn = true;
          conn.projects = list.map((p) => ({
            ref: p.ref || p.id || "",
            name: p.name || p.ref || p.id || "",
            region: p.region || "",
            status: p.status || "ACTIVE",
          })).filter((p) => p.ref);

          if (!conn.projectRef && conn.projects.length > 0) {
            conn.projectRef = conn.projects[0].ref;
            conn.detectedFrom = conn.detectedFrom || "Supabase CLI";
          }
        }
      } else {
        conn.cliLoggedIn = false;
      }
    }

    if (!conn.supabaseUrl && conn.projectRef) {
      conn.supabaseUrl = `https://${conn.projectRef}.supabase.co`;
    }

    // If CLI is logged in and we have a projectRef but no anonKey yet, fetch publishable/anon key automatically!
    if (conn.cliLoggedIn && conn.projectRef && !conn.anonKey) {
      await fetchApiKeysForProject(conn.projectRef);
    }

    // Load saved auth session if available
    if (conn.supabaseUrl && conn.anonKey && !conn.accessToken) {
      await ensureDemoAuth();
    }

    return snapshot();
  }

  async function fetchApiKeysForProject(ref) {
    const res = await runShell(
      `PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" supabase projects api-keys --remote=${shellQuote(ref)} --output-format json`,
      "/",
      10000
    );
    if (!res || res.code !== 0 || !res.stdout) return false;
    const parsed = parseCliJson(res.stdout);
    const rows = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.keys) ? parsed.keys : []);
    const pub =
      rows.find((r) => r.type === "publishable" || String(r.api_key || "").startsWith("sb_publishable_")) ||
      rows.find((r) => r.name === "anon");
    if (pub && pub.api_key) {
      conn.anonKey = pub.api_key;
      return true;
    }
    return false;
  }

  async function selectProject(ref) {
    if (!ref) return snapshot();
    conn.projectRef = ref;
    conn.supabaseUrl = `https://${ref}.supabase.co`;
    conn.accessToken = "";
    conn.authEmail = "";
    conn.authUserId = "";
    if (conn.cliLoggedIn) {
      await fetchApiKeysForProject(ref);
    }
    if (conn.anonKey) {
      await ensureDemoAuth();
    }
    return snapshot();
  }

  async function ensureDemoAuth(customEmail, customPassword) {
    if (!conn.supabaseUrl || !conn.anonKey) return false;
    const email = customEmail || `investigator+${conn.projectRef || "demo"}@mardo.app`;
    const password = customPassword || "MardoBuilderDay2026!";

    try {
      const r1 = await fetch(`${conn.supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: conn.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (r1.ok) {
        const j = await r1.json();
        if (j.access_token) {
          conn.accessToken = j.access_token;
          conn.authEmail = j.user?.email || email;
          conn.authUserId = j.user?.id || "";
          return true;
        }
      }
      // Try sign up if user doesn't exist yet
      const r2 = await fetch(`${conn.supabaseUrl}/auth/v1/signup`, {
        method: "POST",
        headers: { apikey: conn.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (r2.ok) {
        const j = await r2.json();
        if (j.access_token) {
          conn.accessToken = j.access_token;
          conn.authEmail = j.user?.email || email;
          conn.authUserId = j.user?.id || "";
          return true;
        }
      }
    } catch (err) {
      conn.lastError = `Auth error: ${err.message || err}`;
    }
    return false;
  }

  async function pullRemoteLogs({ service = "all", since = "1h", level = "", limit = 250, outDir = "" }) {
    if (!conn.cliAvailable) return { ok: false, error: "Supabase CLI not found on PATH." };
    if (!conn.cliLoggedIn) return { ok: false, error: "Run `supabase login` in your terminal first, then click Reconnect." };
    if (!conn.projectRef) return { ok: false, error: "Select a Supabase project first." };

    const targetDir = outDir || String(settings.defaultLogDir || "").trim() || "/tmp";
    const services = service === "all"
      ? ["functions", "postgres", "edge", "auth", "storage", "realtime"]
      : [service];

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const outPath = `${targetDir.replace(/\/$/, "")}/supabase-${conn.projectRef}-${service}-${stamp}.ndjson`;

    const allLines = [];
    for (const svc of services) {
      const levelArg = level ? `--level ${shellQuote(level)}` : "";
      const cmd = `PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" supabase logs --remote=${shellQuote(conn.projectRef)} --service ${shellQuote(svc)} --since ${shellQuote(since)} --limit ${Math.min(1000, Math.max(10, Number(limit) || 250))} ${levelArg} --output-format stream-json`;
      const res = await runShell(cmd, "/", 20000);
      if (res && res.code === 0 && res.stdout) {
        for (const raw of res.stdout.split(/\r?\n/)) {
          const t = raw.trim();
          if (!t.startsWith("{")) continue;
          try {
            const obj = JSON.parse(t);
            if (obj.type === "log-entry" && obj.data) {
              const d = obj.data;
              allLines.push(JSON.stringify({
                id: d.id || undefined,
                timestamp: d.timestamp || obj.timestamp || d.ts_ms,
                stream: d.source || `${obj.service || svc}_logs`,
                level: d.level || d.severity_text || undefined,
                event_message: d.event_message || obj.line || "",
                metadata: [d.log_attributes || d],
              }));
            } else {
              if (!obj.stream) obj.stream = `${svc}_logs`;
              allLines.push(JSON.stringify(obj));
            }
          } catch (_) {
            allLines.push(t);
          }
        }
      }
    }

    if (allLines.length === 0) {
      return { ok: false, error: `No remote ${service} logs returned in the last ${since}. Try Trigger Live Incident first!` };
    }

    // Write file safely via POSIX shell without depending on Node path
    const writeRes = await mardo.exec({
      mode: "run",
      program: "/bin/sh",
      args: ["-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "_", outPath],
      cwd: "/",
      timeoutMs: 10000,
      stdin: allLines.join("\n") + "\n",
    });
    if (!writeRes || writeRes.code !== 0) {
      return { ok: false, error: "Failed to write pulled NDJSON file." };
    }
    return { ok: true, path: outPath, count: allLines.length };
  }

  async function runLiveDiagnostics(pinnedEvents = []) {
    if (!conn.supabaseUrl || !conn.anonKey) {
      return { ok: false, error: "Connect a hosted Supabase project first." };
    }
    try {
      // 1. Direct RPC call to get_launch_checklist_diagnostics()
      const rpcRes = await fetch(`${conn.supabaseUrl}/rest/v1/rpc/get_launch_checklist_diagnostics`, {
        method: "POST",
        headers: getAuthHeaders(false),
        body: "{}",
      });
      if (rpcRes.ok) {
        conn.dbDiagnostics = await rpcRes.json();
      }
      // 2. Also invoke Edge Function `incident-triage` to persist a Dreambase checklist run
      let triage = null;
      const fnRes = await fetch(`${conn.supabaseUrl}/functions/v1/incident-triage`, {
        method: "POST",
        headers: getAuthHeaders(false),
        body: JSON.stringify({
          source: "mardo-supabase-logs",
          evidence: pinnedEvents.slice(0, 25).map((e) => ({
            service: e.service,
            level: e.level,
            message: e.message,
            offset: e.offset,
          })),
        }),
      });
      if (fnRes.ok) {
        triage = await fnRes.json();
        if (triage?.db_diagnostics) conn.dbDiagnostics = triage.db_diagnostics;
      }
      return { ok: true, dbDiagnostics: conn.dbDiagnostics, triage };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  }

  async function triggerTrafficBurst(scenario = "checkout-deadlock") {
    if (!conn.supabaseUrl || !conn.anonKey) {
      return { ok: false, error: "Connect a hosted Supabase project first." };
    }
    if (!conn.accessToken) await ensureDemoAuth();
    try {
      const res = await fetch(`${conn.supabaseUrl}/functions/v1/traffic-burst`, {
        method: "POST",
        headers: getAuthHeaders(false),
        body: JSON.stringify({ scenario, count: 8 }),
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 140)}` };
      return { ok: true, data: JSON.parse(text) };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  }

  async function publishIncidentReport({ title, summary, severity = "P1", fileName, fileBytes, searchMetrics, markdown, pinnedEvents, checklistScore = 80 }) {
    if (!conn.supabaseUrl || !conn.anonKey) {
      return { ok: false, error: "Connect a hosted Supabase project first." };
    }
    if (!conn.accessToken) {
      const authed = await ensureDemoAuth();
      if (!authed) {
        return { ok: false, error: "Supabase Auth sign-in required (enable Email auth with auto-confirm or sign in)." };
      }
    }

    const slug = `${Date.now()}-${String(title || "incident").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32)}`;
    const mdStoragePath = `reports/${slug}.md`;
    const ndjsonStoragePath = `evidence/${slug}.ndjson`;

    // 1. Upload Markdown report to Supabase Storage (`incident-artifacts`)
    let uploadedMd = null;
    try {
      const upMd = await fetch(`${conn.supabaseUrl}/storage/v1/object/incident-artifacts/${mdStoragePath}`, {
        method: "POST",
        headers: {
          apikey: conn.anonKey,
          Authorization: `Bearer ${conn.accessToken || conn.anonKey}`,
          "Content-Type": "text/markdown; charset=utf-8",
          "x-upsert": "true",
        },
        body: markdown,
      });
      if (upMd.ok) uploadedMd = mdStoragePath;
    } catch (_) {}

    // 2. Upload pinned evidence NDJSON slice to Supabase Storage
    let uploadedNdjson = null;
    if (pinnedEvents && pinnedEvents.length > 0) {
      const ndjsonText = pinnedEvents.map((e) => e.raw || JSON.stringify(e.parsed || e)).join("\n") + "\n";
      try {
        const upNd = await fetch(`${conn.supabaseUrl}/storage/v1/object/incident-artifacts/${ndjsonStoragePath}`, {
          method: "POST",
          headers: {
            apikey: conn.anonKey,
            Authorization: `Bearer ${conn.accessToken || conn.anonKey}`,
            "Content-Type": "application/x-ndjson",
            "x-upsert": "true",
          },
          body: ndjsonText,
        });
        if (upNd.ok) uploadedNdjson = ndjsonStoragePath;
      } catch (_) {}
    }

    // 3. Insert into Postgres `incident_reports` (fires Supabase Realtime to Web Hub!)
    try {
      const ins = await fetch(`${conn.supabaseUrl}/rest/v1/incident_reports`, {
        method: "POST",
        headers: {
          ...getAuthHeaders(false),
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          author_id: conn.authUserId || null,
          author_label: conn.authEmail || "Mardo Local Studio",
          title: title || `Incident Report — ${fileName || "logs"}`,
          severity,
          summary: summary || "",
          source_file: fileName || "supabase-logs.ndjson",
          source_bytes: Number(fileBytes || 0),
          search_metrics: searchMetrics || "",
          markdown_body: markdown,
          storage_md_path: uploadedMd,
          storage_ndjson_path: uploadedNdjson,
          evidence_count: (pinnedEvents || []).length,
          checklist_score: checklistScore,
        }),
      });
      if (!ins.ok) {
        const errTxt = await ins.text();
        return { ok: false, error: `DB insert failed (${ins.status}): ${errTxt.slice(0, 160)}` };
      }
      const rows = await ins.json();
      const report = Array.isArray(rows) ? rows[0] : rows;

      // 4. Insert pinned rows into `incident_evidence`
      if (report?.id && pinnedEvents && pinnedEvents.length > 0) {
        const evRows = pinnedEvents.slice(0, 50).map((e) => ({
          report_id: report.id,
          event_time: e.tsIso || e.tsShort || "",
          service: e.service || "App",
          level: e.level || "INFO",
          byte_offset: Number(e.offset || 0),
          message: String(e.message || "").slice(0, 500),
          note: String(e.note || ""),
          raw_payload: e.parsed || (() => {
            if (!e.raw) return null;
            try { return JSON.parse(e.raw); } catch (_) { return null; }
          })(),
        }));
        await fetch(`${conn.supabaseUrl}/rest/v1/incident_evidence`, {
          method: "POST",
          headers: getAuthHeaders(false),
          body: JSON.stringify(evRows),
        });
      }

      const publicMdUrl = uploadedMd
        ? `${conn.supabaseUrl}/storage/v1/object/public/incident-artifacts/${uploadedMd}`
        : null;

      return { ok: true, report, publicMdUrl };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  }

  async function fetchRecentIncidents() {
    if (!conn.supabaseUrl || !conn.anonKey) return [];
    try {
      const res = await fetch(
        `${conn.supabaseUrl}/rest/v1/incident_reports?select=id,created_at,title,severity,summary,source_file,source_bytes,evidence_count,checklist_score,storage_md_path,markdown_body,author_label&order=created_at.desc&limit=15`,
        { headers: getAuthHeaders(false) }
      );
      if (!res.ok) return [];
      const rows = await res.json();
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  async function fetchRecentTelemetry() {
    if (!conn.supabaseUrl || !conn.anonKey) return [];
    try {
      const res = await fetch(
        `${conn.supabaseUrl}/rest/v1/demo_telemetry?select=id,created_at,trace_id,service,level,message,latency_ms&order=created_at.desc&limit=12`,
        { headers: getAuthHeaders(false) }
      );
      if (!res.ok) return [];
      const rows = await res.json();
      return Array.isArray(rows) ? rows : [];
    } catch (_) {
      return [];
    }
  }

  function snapshot() {
    return {
      cliAvailable: conn.cliAvailable,
      cliLoggedIn: conn.cliLoggedIn,
      connected: Boolean(conn.supabaseUrl && conn.anonKey),
      authenticated: Boolean(conn.accessToken),
      authEmail: conn.authEmail,
      projectRef: conn.projectRef,
      supabaseUrl: conn.supabaseUrl,
      detectedFrom: conn.detectedFrom,
      projects: conn.projects,
      dbDiagnostics: conn.dbDiagnostics,
      lastError: conn.lastError,
    };
  }

  return {
    detectConnection,
    selectProject,
    ensureDemoAuth,
    pullRemoteLogs,
    runLiveDiagnostics,
    triggerTrafficBurst,
    publishIncidentReport,
    fetchRecentIncidents,
    fetchRecentTelemetry,
    snapshot,
  };
}

function shellQuote(s) {
  return "'" + String(s || "").replace(/'/g, "'\\''") + "'";
}
