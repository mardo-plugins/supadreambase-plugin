# SupaDreambase (`mardo.supadreambase-plugin`)

> **Don't Panic.** Open 50 GiB of Supabase logs locally in 180 ms. Find the Postgres deadlock in under 4 ms. Audit with the Dreambase 17-Point Launch Checklist. Publish Markdown incident reports live to Supabase.

![SupaDreambase structured 50 GiB log viewer, split native canvas, and Supabase + Dreambase sidebar in Mardo](screenshots/preview.png)

- **Live Demo & Incident Hub:** https://mardo.app/builder-day-plugin
- **Repository:** https://github.com/mardo-plugins/supadreambase-plugin

## Requirements

- **Mardo 1.2.8 or newer** (`exec:plugin:` + `doc.revealBytes`)
- **Node.js** on `PATH` (Homebrew `/opt/homebrew/bin`, `/usr/local/bin`, `nvm`, or Volta) for the bundled `slice-reader` helper
- Optional: **Supabase CLI** (`supabase login`) for pulling live remote logs and connecting hosted Supabase projects

## Features

- **120 Hz Structured Log Viewer (`viewer.js`, `viewer.css`, `log_parser.js`):** Renders `.ndjson`, `.jsonl`, and `.log` files (from 1 KB to 50 GiB+) with severity highlighting, structured field filtering (`level:error`, `stream:postgres`, `status:504`), a 64-bucket error-density timeline scrubber, expandable JSON metadata, related-event correlation navigation (`cf_ray`, `request_id`, `session_id`, `execution_id`), `Structured | Split | Raw` switching, and Markdown incident report export without modifying a single byte of the source log. Ordinary Markdown files remain untouched.
- **Bundled `mardo-super-search` (`min-bloom`):** Ships the universal signed & Apple-notarized `bin/mardo-super-search` engine (`0.977%` persistent mmap index shared under `~/Library/Caches/Mardo/LargeSuperSearch/`, `34.5 MiB` peak RAM, `0` false negatives) paired with `bin/slice-reader` for `< 1 ms` random-access byte windows. Works completely standalone or co-installed alongside **Large Super Search** (`mardo.large-super-search`).
- **Supabase & Dreambase Connector (`sidebar.js`, `supabase_client.js`, `dreambase_checklist.js`):** Auto-connects via `supabase` CLI / `.env.local`, pulls remote NDJSON via `supabase logs --remote --output-format stream-json`, triggers live Edge Function bursts, runs the Dreambase 17-Point Launch Checklist (`dreambase.com/supabase-launch-checklist`), and publishes Markdown incident reports directly to Supabase Database (RLS), Auth, Storage (`incident-artifacts`), Edge Functions (`traffic-burst`, `incident-triage`), and Realtime.

## Shortcuts

- **`Ctrl-Opt-Cmd-L`** — Toggle Structured Log Viewer (`Structured` / `Raw`)
- **`Ctrl-Opt-Cmd-B`** — Toggle Supabase & Dreambase Sidebar

## Install in Mardo

```sh
# Install directly from the GitHub Release (requires Mardo 1.2.8+)
mardo plugin install https://github.com/mardo-plugins/supadreambase-plugin/releases/download/v0.9.2/mardo.supadreambase-plugin-0.9.2.zip

# Or install a local clone / downloaded .zip
mardo plugin install .
```

Or open **Mardo → Settings (`Cmd-,`) → Plugins → Install…** and choose the `.zip` archive or plugin folder.
