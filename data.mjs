import { execFileSync } from "node:child_process";
import { readFile, mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export async function exams(data) {
  const tables = await Promise.all(["ssc", "rrb"].map(async board =>
    JSON.parse(await readFile(join(data, "ref/content", board, "exams.json"), "utf8")).exams));
  return tables.flat();
}

export const dataPath = (file, task, adapter = "sarkariresult") => `cycles/${file.cycle.id}-${adapter}-${task}.json`;

export async function gate(data, file, task, adapter) {
  const cwd = await mkdtemp(join(tmpdir(), "fetcher-g1-"));
  try {
    git(data, "worktree", "add", "--detach", cwd, "origin/main");
    await mkdir(join(cwd, "cycles"), { recursive: true });
    const path = dataPath(file, task, adapter);
    await writeFile(join(cwd, path), JSON.stringify(file, null, 2) + "\n");
    // Preview only this proposal. Older inbox files can mask its conflicts.
    const inbox = await mkdtemp(join(tmpdir(), "fetcher-inbox-"));
    try {
      await writeFile(join(inbox, path.split("/").at(-1)), JSON.stringify(file));
      const check = (...args) => execFileSync(process.execPath, args, { cwd, encoding: "utf8" });
      console.log(check("checks/check-data-pr.mjs", "--base", "origin/main").trim());
      const output = check("checks/import-cycles.mjs", "--dry", "--inbox", inbox,
        "--content", join(cwd, "ref/content"));
      console.log(output.trim());
      return output.split("\n").filter(line => line.startsWith("Conflict:"));
    } finally {
      await rm(inbox, { recursive: true, force: true });
    }
  } finally {
    try { git(data, "worktree", "remove", "--force", cwd); }
    finally { await rm(cwd, { recursive: true, force: true }); }
  }
}
