# SupaDreambase (`mardo.supadreambase-plugin`)

> **Don't Panic.** Open 50 GiB of Supabase logs locally in 180 ms. Find the Postgres deadlock in 2.55 ms. Audit with the Dreambase 17-Point Launch Checklist. Publish Markdown incident reports live to Supabase.

- **Live Demo & Incident Hub:** https://supadreambase-plugin.flooflogic.workers.dev
- **Repository:** https://github.com/mardo-plugins/supadreambase-plugin
- **Hosted Supabase Project (`dont-panic-logs`):** https://yfxhnalrblinkipmigei.supabase.co

## Features

- **120 Hz Structured Log Viewer (`viewer.js`, `viewer.css`, `log_parser.js`):** Renders `.ndjson`, `.jsonl`, and `.log` files (from 1 KB to 50 GiB+) with severity highlighting, structured field filtering (`level:error`, `stream:postgres`, `status:504`), a 64-bucket error-density timeline scrubber, expandable JSON metadata, related-event correlation navigation (`cf_ray`, `request_id`, `session_id`, `execution_id`), `Structured | Split | Raw` switching, and Markdown incident report export without modifying a single byte of the source log.
- **Reuses Mardo's `mardo-super-search` (`min-bloom`):** Searches 50.00 GiB (107M lines) in **2.55 ms** median (`0.977%` index, `34.5 MiB` peak RAM, `0` false negatives) paired with `slice_reader.mjs` for `< 1 ms` random-access byte windows.
- **Supabase & Dreambase Connector (`sidebar.js`, `supabase_client.js`, `dreambase_checklist.js`):** Auto-connects via `supabase` CLI / `.env.local`, pulls remote NDJSON via `supabase logs --remote --output-format stream-json`, triggers live Edge Function bursts, runs the Dreambase 17-Point Launch Checklist (`dreambase.com/supabase-launch-checklist`), and publishes Markdown incident reports directly to Supabase Database (RLS), Auth, Storage (`incident-artifacts`), Edge Functions (`traffic-burst`, `incident-triage`), and Realtime.

## Install in Mardo

```sh
mardo plugin install https://github.com/mardo-plugins/supadreambase-plugin
# or locally:
mardo plugin install .
```
