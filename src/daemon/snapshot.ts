// WIP snapshot: commit the working tree into a throwaway commit using a temporary index. The daemon sends it to the
// gtv server as a git bundle (bundleSnapshot); tests and old setups can still force-push it to refs/gtv/<dev>/<workspace>.
// The dev's branch, index and stash are never touched.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../shared/util.ts";

const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: "gtv-snapshot",
  GIT_AUTHOR_EMAIL: "gtv@localhost",
  GIT_COMMITTER_NAME: "gtv-snapshot",
  GIT_COMMITTER_EMAIL: "gtv@localhost",
};

const lastTree = new Map<string, string>();

export interface SnapshotResult {
  sha: string;
  tree: string;
  branch?: string;
  pushed: boolean;
  /** The working tree differs from the last snapshot taken for this ref. */
  changed: boolean;
}

/** The ref a bundle carries the snapshot under (the server reads this name). */
const BUNDLE_REF = "refs/gtv-local/snapshot";

/**
 * A git bundle with the snapshot commit. By default it leaves out what the remote-tracking branches already have
 * (the server mirrors the same remote); `full` sends the whole history, for when the server lacks those commits.
 */
export async function bundleSnapshot(top: string, sha: string, opts: { remote?: string; full?: boolean } = {}): Promise<Uint8Array> {
  const dir = mkdtempSync(join(tmpdir(), "gtv-snap-"));
  try {
    const repo = join(dir, "repo.git");
    await git(top, ["init", "--bare", "--quiet", repo]);
    const objects = (await git(top, ["rev-parse", "--path-format=absolute", "--git-path", "objects"])).stdout.trim();
    const env = { GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    await git(repo, ["update-ref", BUNDLE_REF, sha], { env });
    const file = join(dir, "snapshot.bundle");
    const remote = opts.remote ?? "origin";
    const remoteHeads = opts.full
      ? []
      : (await git(top, ["for-each-ref", "--format=%(objectname)", `refs/remotes/${remote}/`])).stdout.trim().split("\n").filter(Boolean);
    const args = ["bundle", "create", "--quiet", file, BUNDLE_REF];
    if (remoteHeads.length) args.push("--not", ...remoteHeads);
    const r = await git(repo, args, { env, allowFail: true });
    // Nothing new beyond the remote (the snapshot is a commit the remote already has): send it whole.
    if (r.code !== 0 && remoteHeads.length) await git(repo, ["bundle", "create", "--quiet", file, BUNDLE_REF], { env });
    else if (r.code !== 0) throw new Error(`git bundle failed: ${r.stderr.trim()}`);
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function repoTop(dir: string): Promise<string | undefined> {
  const r = await git(dir, ["rev-parse", "--show-toplevel"], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : undefined;
}

export async function currentBranch(dir: string): Promise<string | undefined> {
  const r = await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true });
  const b = r.stdout.trim();
  return r.code === 0 && b !== "HEAD" ? b : undefined;
}

/** Returns undefined when `dir` is not a git repo. Skips the push when the tree did not change. */
export async function snapshotWorktree(dir: string, ref: string, opts: { remote?: string; push?: boolean } = {}): Promise<SnapshotResult | undefined> {
  const top = await repoTop(dir);
  if (!top) return undefined;
  const indexDir = mkdtempSync(join(tmpdir(), "gtv-index-"));
  const env = { GIT_INDEX_FILE: join(indexDir, "index"), ...SNAPSHOT_IDENTITY };
  try {
    const head = await git(top, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true });
    const headSha = head.code === 0 ? head.stdout.trim() : undefined;

    await git(top, headSha ? ["read-tree", headSha] : ["read-tree", "--empty"], { env });
    await git(top, ["add", "-A"], { env });
    const tree = (await git(top, ["write-tree"], { env })).stdout.trim();
    const branch = await currentBranch(top);

    const key = `${top}|${ref}`;
    const commitArgs = ["commit-tree", tree, "-m", `gtv wip snapshot${branch ? ` of ${branch}` : ""}`];
    if (headSha) commitArgs.splice(2, 0, "-p", headSha);
    const sha = (await git(top, commitArgs, { env })).stdout.trim();

    if (lastTree.get(key) === `${tree}|${headSha}`) return { sha, tree, branch, pushed: false, changed: false };
    if (opts.push !== false) {
      await git(top, ["push", "--quiet", "--force", opts.remote ?? "origin", `${sha}:${ref}`]);
    }
    lastTree.set(key, `${tree}|${headSha}`);
    return { sha, tree, branch, pushed: opts.push !== false, changed: true };
  } finally {
    rmSync(indexDir, { recursive: true, force: true });
  }
}

/** Forget the last snapshot of a ref, so the next one is sent even if nothing changed (after a failed upload). */
export function forgetSnapshot(top: string, ref: string): void {
  lastTree.delete(`${top}|${ref}`);
}
