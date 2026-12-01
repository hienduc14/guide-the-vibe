// A real server, two local daemons and git clones exercise the board-to-merge workflow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { Daemon } from "../src/daemon/daemon.ts";
import { loadConfig } from "../src/server/config.ts";
import { startServer } from "../src/server/main.ts";
import { NullBrain } from "../src/server/brain/types.ts";
import { git, run } from "../src/shared/util.ts";
import { makeOrigin, tempDir } from "./helpers.ts";

process.env.GTV_QUIET = "1";
process.env.GTV_NO_NOTIFY = "1";

async function port(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const n = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return n;
}

async function waitFor<T>(fn: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("timed out waiting for workflow state");
}

test("two developers take assigned work through real daemons and merge it", async () => {
  const fixture = resolve("examples/bean-board");
  const files: Record<string, string> = { "package.json": readFileSync(join(fixture, "package.json"), "utf8") };
  for (const file of readdirSync(join(fixture, "app"))) files[`app/${file}`] = readFileSync(join(fixture, "app", file), "utf8");
  const origin = await makeOrigin(files);
  const srv = await startServer(
    loadConfig({ GTV_DATA: tempDir(), GTV_REPO_URL: origin.bare, GTV_POLL_MS: "250", GTV_PORT: "0", GTV_HOST: "127.0.0.1" } as NodeJS.ProcessEnv),
    { brain: new NullBrain() },
  );
  const server = `http://127.0.0.1:${srv.port}`;
  const alice = new Daemon({ dev: "alice", server, port: await port(), remote: "origin", snapshotDebounceMs: 100 });
  const bob = new Daemon({ dev: "bob", server, port: await port(), remote: "origin", snapshotDebounceMs: 100 });
  try {
    const aDir = await origin.clone("alice");
    const bDir = await origin.clone("bob");
    for (const dev of ["alice", "bob"]) srv.hub.members.add("default", dev, "developer", null);
    await alice.start();
    await bob.start();
    async function api(path: string, body?: unknown) {
      const res = await fetch(`${server}/v1/p/default${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", "x-gtv-dev": "lead" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = (await res.json()) as any;
      assert.equal(res.status, 200, JSON.stringify(json));
      return json;
    }
    async function daemon(d: Daemon, path: string, body: unknown) {
      const res = await fetch(`http://127.0.0.1:${d.cfg.port}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      assert.equal(res.status, 200, text);
      return text ? JSON.parse(text) : undefined;
    }
    const taskA = await api("/board", { title: "Filter drinks", assignee: "alice" });
    const taskB = await api("/board", { title: "Favorite drinks", assignee: "bob" });
    const devs = [
      { daemon: alice, agent: "claude", dir: aDir, task: taskA, file: "app/filter.js", patch: "filter.patch" },
      { daemon: bob, agent: "codex", dir: bDir, task: taskB, file: "app/favorites.js", patch: "favorites.patch" },
    ];
    for (const d of devs) {
      await git(d.dir, ["checkout", "-q", "-b", `feature/${d.agent}`]);
      await daemon(d.daemon, `/hook/${d.agent}`, { session_id: `${d.agent}-session`, cwd: d.dir, hook_event_name: "SessionStart", source: "startup" });
      const tool = (name: string, args: unknown) => daemon(d.daemon, `/api/${name}`, { agent: d.agent, cwd: d.dir, args });
      assert.match((await tool("pick_task", { task_id: d.task.id })).text, /Next:/);
      assert.match((await tool("register_task", { title: d.task.title, resources: [{ kind: "path", value: d.file }] })).text, /Registered task/);
      await git(d.dir, ["apply", join(fixture, "patches", d.patch)]);
      await daemon(d.daemon, `/hook/${d.agent}`, {
        session_id: `${d.agent}-session`,
        cwd: d.dir,
        hook_event_name: "PostToolUse",
        tool_name: d.agent === "claude" ? "Write" : "apply_patch",
        tool_input: d.agent === "claude" ? { file_path: join(d.dir, d.file) } : { command: `*** Begin Patch\n*** Update File: ${d.file}\n*** End Patch` },
        tool_response: {},
      });
    }
    await waitFor(() => bob.stateOf("default")?.tasks.some((t) => t.dev === "alice" && t.title === taskA.title));
    await waitFor(() => alice.stateOf("default")?.tasks.some((t) => t.dev === "bob" && t.title === taskB.title));
    await waitFor(
      () =>
        srv.hub
          .live("default")!
          .engine.store.workspaces()
          .filter((w) => w.snapshot_sha).length === 2,
    );
    await waitFor(() => bob.stateOf("default")?.workspaces.some((w) => w.dev === "alice" && !!w.snapshot_sha));
    await waitFor(() => alice.stateOf("default")?.workspaces.some((w) => w.dev === "bob" && !!w.snapshot_sha));
    const chat = await api(`/board/${taskA.id}/chat`, { body: "@bob Please verify favorites still work when Tea is selected." });
    await waitFor(() => [...bob.inbox.values()].some((m) => m.ref_id === chat.id));
    assert.ok(![...alice.inbox.values()].some((m) => m.ref_id === chat.id));
    const delivery = await daemon(bob, "/hook/codex", {
      session_id: "codex-session",
      cwd: bDir,
      hook_event_name: "UserPromptSubmit",
      prompt: "What's next?",
    });
    assert.match(JSON.stringify(delivery), /Please verify favorites still work/);
    await waitFor(
      () =>
        !srv.hub
          .live("default")!
          .engine.store.pendingMessages("bob")
          .some((m) => m.ref_id === chat.id),
    );
    const local = await api(`/board/${taskA.id}/chat`, { body: "The tea naming decision is recorded here for reference." });
    assert.ok(
      !srv.hub
        .live("default")!
        .engine.store.pendingMessages("bob")
        .some((m) => m.ref_id === local.id),
    );
    const taskChat = await daemon(bob, "/api/task_chat", { agent: "codex", cwd: bDir, args: { task_id: taskA.id } });
    assert.match(taskChat.text, /tea naming decision/);
    for (const d of devs) {
      await git(d.dir, ["add", "-A"]);
      await git(d.dir, ["commit", "-qm", d.task.title]);
      const before = srv.hub
        .live("default")!
        .engine.store.workspaces()
        .find((w) => w.dev === d.daemon.cfg.dev)!.snapshot_sha;
      await daemon(d.daemon, "/snapshot", { cwd: d.dir });
      await waitFor(
        () =>
          srv.hub
            .live("default")!
            .engine.store.workspaces()
            .find((w) => w.dev === d.daemon.cfg.dev)?.snapshot_sha !== before,
      );
      const result = await daemon(d.daemon, "/api/finish_task", { agent: d.agent, cwd: d.dir, args: { summary: d.task.title } });
      assert.match(result.text, /marked done/);
      assert.equal((await api(`/board/${d.task.id}`)).status, "review");
      await git(d.dir, ["push", "-q", "origin", `HEAD:refs/heads/feature/${d.agent}`]);
    }
    const integrator = await origin.clone("integrator");
    for (const d of devs) {
      await git(integrator, ["fetch", "-q", "origin", `feature/${d.agent}`]);
      await git(integrator, ["merge", "-q", "--no-ff", "FETCH_HEAD", "-m", `Merge ${d.task.title}`]);
      await git(integrator, ["push", "-q", "origin", "HEAD:main"]);
      await waitFor(async () => (await api(`/board/${d.task.id}`)).status === "done");
    }
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const app = await run(process.execPath, ["--test"], { cwd: integrator, env });
    assert.equal(app.code, 0, `${app.stdout}\n${app.stderr}`);
    assert.match(app.stdout, /pass 2/);
  } finally {
    await alice.stop();
    await bob.stop();
    await srv.close();
    origin.cleanup();
  }
});
