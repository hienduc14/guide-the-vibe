# Demo readiness check — 2026-12-01

Fetched `origin/main` before review (baseline `e57158f`). The dev server on
`tokyo-lxd`, https://gtv.tenantry.site/, was running that same commit.

## Repairs

- Concurrent snapshots use separate temporary Git indexes. Concurrent bundles
  use separate temporary bare repositories, preserving the bundle ref expected
  by the server without sharing a mutable ref between worktrees.
- The daemon serializes uploads within a workspace and schedules a fresh
  snapshot after an in-flight upload, so an older upload cannot overwrite newer WIP.
- Sessions are scoped by project, workspace and agent as well as the agent's
  session ID. Tasks and inbox messages stay with the correct workspace. Claude's
  wake-up request includes its cwd; ambiguous legacy requests do not drain inboxes.
- Uploaded SHA validation runs under the Git import lock.
- QA and registration clear their response timeout timers when Brain finishes.
- The demo script checks its port before deleting its temporary data. Starting
  a second demo on a busy port now preserves the running demo's database.
- The inbox's person filter uses the same select as the task board. The previous
  row of buttons overflowed a 390px viewport with six members.

## Verification

Node 24.22.2, using the repository's configured commands:

- `npm run check`: typecheck, formatting and all 144 harness tests passed; an additional occupied-port regression passed.
- `npm run web:build`: dashboard typecheck and production build passed.
- `npm run build:npm`: standalone CLI bundle built.
- Added regression coverage for eight simultaneous snapshots, twelve concurrent
  bundles with alternating SHAs, a mismatched upload SHA, a reused agent session
  ID in two workspaces, separate task/inbox routing, and an upload held open while
  another snapshot is requested.
- Existing integration tests run a real Operator, two real daemons and Git
  clones. They verify L0/L1/L2 detection, Claude ask, Codex deny-once, Q&A relay
  and waking the waiting agent. Brain responses and native hook payloads in this
  suite are scripted; this is not two live model sessions.
- Headless Chromium: nine routes at 1440px and 390px, login, task creation, opening
  a conflict and sending guidance to both agents passed on an isolated local
  demo. No page errors or viewport overflow after the filter repair.
- Authenticated read-only browser smoke on the public dev URL: overview, work,
  inbox, talk and settings for all three existing projects, plus Brain settings;
  no JavaScript page errors.

## Demo prerequisites and limits

Claude Code 2.1.333 on this test machine has reached its weekly inference limit;
its live model response could not be tested. Codex CLI 0.172.0 also ran GTV SessionStart, UserPromptSubmit and Stop hooks
in an isolated temporary project; its daemon connected and uploaded a snapshot.
The live server Brain probe returned OK in 3.2 seconds. Codex requires project hooks to be trusted
in `/hooks` before normal invocations execute them.

CLI version is bumped to 0.2.4 so an upgrade restarts older daemons.
`gtv on` and hook repair now explicitly explain Codex hook approval.

Daemon fixes require updating/restarting the developer's local CLI, in addition
to deploying the Operator. No npm publication is included in this change.
The conflict engine is advisory and depends on agents receiving and acting on
warnings; a clean Git merge alone does not establish application correctness.

## Local demo reset during verification

An initial `npm run demo` encountered an existing process on port 7395 after
resetting `/tmp/gtv-demo`. The old databases were recovered from that process's
open descriptors into `/tmp/gtv-demo-before-audit-backup`; both passed SQLite
`integrity_check`. Port 7395 was then restarted with a fresh generated demo.
The public dev server's data was unaffected. The port preflight and regression
test above prevent this startup failure from resetting a running demo again.
