import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

test("demo refuses an occupied port before deleting existing demo data", async () => {
  const root = mkdtempSync(join(tmpdir(), "gtv-demo-port-"));
  const dir = join(root, "gtv-demo");
  mkdirSync(dir);
  const marker = join(dir, "keep.txt");
  writeFileSync(marker, "existing demo data");
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "0.0.0.0", done));
  try {
    const port = (server.address() as { port: number }).port;
    const child = spawn(process.execPath, [resolve("scripts/demo.ts")], {
      env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root, GTV_PORT: String(port), GTV_HOST: "0.0.0.0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const code = await new Promise<number | null>((done, reject) => {
      child.once("error", reject);
      child.once("exit", done);
    });
    assert.notEqual(code, 0);
    assert.match(stderr, /EADDRINUSE/);
    assert.equal(readFileSync(marker, "utf8"), "existing demo data");
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  }
});
