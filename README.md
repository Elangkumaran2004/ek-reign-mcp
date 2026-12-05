# agent-jobs-mcp

An MCP server (a learning sample) that gives Claude Code seven tools for two slow, everyday engineering chores:
**investigating a support thread** and **reviewing a pull request**, plus two quick lookups.

The slow work runs as background Claude Code sessions ("jobs") behind a **LIVE switch** that starts **OFF**:
jobs read real data but write nothing.

It shows the main MCP ideas in one small, tested codebase: tools with input schemas, two transports (stdio and
Streamable HTTP), long-running jobs, a server that is also an MCP client, strict input validation, and layered safety.

---

## What you need

- Node.js 20 or newer
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), with the skills your jobs should run
  (`skills` in the site settings)
- GitHub CLI (`gh`), logged in, for `pr_info`
- Optional, for `store_lookup`: a read-only MySQL MCP server registered in Claude Code

## Set up

```bash
npm install
mkdir config
cp site.example.json config/site.json    # then put your own workspace values in it
npm test
```

`config/` is git-ignored: your workspace values, the LIVE switch and the HTTP token never reach the repository.

Register it with Claude Code:

- **This folder only:** the repo's `.mcp.json` does it. Open Claude Code in this folder and approve the `agent-jobs` server.
- **Another project:** run this inside that project:
  `claude mcp add agent-jobs --scope local -- node /path/to/agent-jobs-mcp/src/stdio.mjs`

Claude Code starts the server itself over stdio. Running `npm start` by hand just waits for input; that is expected.

## Site settings (`config/site.json`)

Everything that belongs to one workspace lives here, not in the code. `site.example.json` shows every key with
made-up values (the tests run against it).

| Key | What |
|---|---|
| `slack.hosts`, `slack.support_channel`, `slack.support_channel_name` | Which Slack workspace and channel a support thread link must come from |
| `github.org`, `github.repos` | Which repos the PR tools accept, tried in this order when only a number is given |
| `ticket_prefix` | Ticket keys to pick out of PR titles and branches (`PROJ` finds `PROJ-123`) |
| `skills.support`, `skills.review` | The Claude Code skills a job runs |
| `job_cwd`, `job_env` | Folder a job session runs in, and extra environment variables for it |
| `extra_deny` | Deny rules for tools only your setup has (added to the built-in list) |
| `freezes` | Code-freeze windows `pr_info` warns about |
| `store_db.*` | The read-only database server, table, columns, masked columns, admin-link pattern and hint rules for `store_lookup` |

The file is checked when the server starts: table and column names must be plain names (they go into SQL), patterns
must compile, ids must look like ids. A wrong value stops the server with a clear message.

## The LIVE switch

| Mode | What a job may do |
|---|---|
| **OFF** (default) | Read anything the investigation needs (Slack thread, Datadog, read-only DB, code, Jira, GitHub). Write **nothing**. The draft reply and the Jira changes it *would* have made come back in the job result. |
| **ON** | Also the support skill's normal outward steps: a Slack **draft** (never a post) and its Jira ticket update. |
| **Always blocked** | Posting to Slack, GitHub writes (approve / comment / merge / push), new Jira issues, file edits, WhatsApp, browsers, Datadog/Statsig writes, starting more jobs. |

```bash
node src/switch.mjs status
node src/switch.mjs on --confirm     # only when you decide to go live
node src/switch.mjs off
```

There is **no MCP tool** for the switch: an AI calling the tools can never turn its own safety switch on.
A job keeps the mode it started with.

## The tools

| Tool | Kind | What it does |
|---|---|---|
| `checkout_support_start` | job (3–15 min) | Runs the support skill on one support-channel thread link |
| `pr_review_start` | job (lite 2–8, full 5–20 min) | Runs the review skill; review only, in both modes |
| `job_status` | quick | Status, current step, result. `wait_seconds` (≤ 50) waits for the finish |
| `jobs_list` | quick | Newest jobs + the switch position |
| `job_cancel` | quick | Stops a job and its hidden session |
| `store_lookup` | quick (~1–4 s) | Store by code / admin link / domain from the **read-only** DB; settings with hints, ids shown as set/empty |
| `pr_info` | quick (~4 s) | PR facts via `gh`: size, files, CI, approvals, tickets, code-freeze note |

Max 2 jobs at a time (protects your Claude usage limit). A job is stopped after 45 min.

Ask Claude in plain words, for example:

- "Look up store 2104"
- "What's the state of PR 123?"
- "Investigate this thread: https://example-team.slack.com/archives/C0123ABCDEF/p…"
- "Review PR 123 in lite mode"

---

## How it works: each MCP idea and where it lives

| Idea | Where | In one line |
|---|---|---|
| Server, tools, input schemas | `src/server.mjs` | `registerTool(name, {description, inputSchema: z.object(...), annotations}, handler)`. The SDK checks the input against the schema before the handler runs. |
| Descriptions + instructions | `src/server.mjs` | The calling AI decides *when* to use a tool from its description, and reads the server `instructions` once. |
| Annotations | `src/server.mjs` | Hints for the client: `readOnlyHint`, `destructiveHint`, `openWorldHint`. Hints, not enforcement. |
| Tool errors | `guarded()` in `src/server.mjs` | A caller mistake becomes `isError: true` with a plain message; the AI sees it and can correct itself. |
| Two doors (transports) | `src/stdio.mjs`, `src/http.mjs` | **stdio**: Claude Code starts the program and talks over stdin/stdout, no port. **Streamable HTTP**: a URL, guarded by Host / Origin checks and a bearer token. Same tools behind both. |
| Long work | `src/jobs.mjs` | "Start now, check later": `*_start` returns an id at once, `job_status` follows it. Each job is a detached hidden Claude session writing to a file, so it survives the window closing. |
| A server that is also a client | `storeLookup` in `src/lookups.mjs` | Starts your existing read-only database MCP server and calls its `mysql_query` tool, so this server never holds a DB password. |
| Strict inputs | `src/validate.mjs` | Every input is parsed, checked against a narrow pattern and **rebuilt**. Only the rebuilt value reaches a prompt, command or query. |
| Workspace settings | `src/site.mjs` | One checked settings file instead of company values in the code. |
| Safety | `src/safety.mjs` + watch in `src/jobs.mjs` | Deny rules handed to the job session (`claude --settings`), plus a watch on every tool call that stops the job if a blocked tool ever shows up. |

### What probing the deny rules showed

- A denied tool **disappears** from the session (exact names, whole servers like `mcp__notes`, and prefix wildcards
  like `mcp__claude_ai_Datadog__search_*` all work).
- **Subagents inherit** the rules: a subagent could not find a denied tool, so a multi-agent review skill is covered.
- MCP servers that are still starting add their tools **later**, so the tool list at session start is not complete.
  That is why `jobs.mjs` also watches each tool call, not only the start.
- Shell (`Bash(...)`) rules are prefix rules: they catch the usual forms (`gh pr merge …`) but not every possible
  spelling. The job instructions forbid writes too; that is the second layer.
- A job session also gets `AJ_JOB_ID`, and a server that sees it refuses to start jobs, whatever name it was
  registered under.

### Files on disk

| Path | What |
|---|---|
| `config/site.json` | your workspace settings (missing = the example values) |
| `config/live.json` | the switch (missing or broken = OFF) |
| `config/http-token` | the HTTP door's token (created on first HTTP start) |
| `jobs/<id>.json` | job status (rebuilt from the output file) |
| `jobs/<id>.prompt.md`, `.settings.json` | exactly what the hidden session was told and which tools it was denied |
| `jobs/<id>.out.jsonl`, `.err.log` | the session's raw output |

### Environment variables

| Variable | Default | What |
|---|---|---|
| `AJ_HOME` | this folder | where `config/` and `jobs/` live |
| `AJ_SITE_FILE` | `config/site.json` | another settings file |
| `AJ_CLAUDE_EXE` | npm's global `claude.exe` (Windows) | the Claude Code program; set it on macOS / Linux |
| `AJ_CLAUDE_JSON` | `~/.claude.json` | Claude Code's config (for the database server's launch entry) |
| `AJ_JOB_CWD` | `job_cwd`, else this folder | folder a job session runs in |
| `AJ_DB_SERVER` | `store_db.server` | database MCP server name |
| `AJ_MAX_RUNNING`, `AJ_JOB_TIMEOUT_MS` | 2, 45 min | job limits |
| `AJ_PORT` | 8790 | HTTP door port |
| `AJ_FAKE_CLAUDE`, `AJ_FAKE_GH` | none | test stand-ins |

## Tests

```bash
npm test
```

33 tests, no live calls: stand-in programs replace `claude` and `gh` (`test/fakes/`), `AJ_HOME` points the switch
and jobs to a temp folder, and `AJ_SITE_FILE` points to `site.example.json`. They cover both doors, the job
lifecycle, both safety stops, crash, cancel, the running-jobs limit, timeout, the settings checks and injection attempts.

To click through the tools in a browser: `npx @modelcontextprotocol/inspector node src/stdio.mjs`.

## HTTP door

```bash
node src/http.mjs                 # http://127.0.0.1:8790/mcp
node src/http.mjs --show-token    # the token for a client's "Authorization: Bearer …" header
```

It listens on this machine only (127.0.0.1) and refuses any Host other than localhost.

## Before sharing with other people

Opening the port is not enough. The job tools act with **your own** Slack, Jira, GitHub and database access, so
anyone holding the token would act through your accounts. Sharing needs its own design first, for example: each
person runs their own copy with their own logins, or a hosted version where each person signs in (MCP supports
OAuth for this).

