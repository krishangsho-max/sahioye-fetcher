import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const fetchScript = fileURLToPath(new URL("../fetch.mjs", import.meta.url));
const failure = /A fetch failed\. No data PRs opened for this run\./;

test("prepare records a failed run after three Hub task-list timeouts", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "fetch-run-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const board of ["ssc", "rrb"]) {
    const dir = join(cwd, "data", "ref", "content", board);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "exams.json"), '{"exams":[]}');
  }

  const mock = `
    globalThis.fetch = async (_, { body }) => {
      if (JSON.parse(body).params.name !== "get_my_tasks") throw Error("Unexpected Hub call");
      console.log("Task-list attempt");
      throw new DOMException("Fixture timeout", "TimeoutError");
    };
  `;
  const env = { ...process.env, GITHUB_RUN_ID: "1", DATA_CHECKOUT: join(cwd, "data"),
    HUB_MCP_URL: "https://hub.example.test/mcp", HUB_WORKER_TOKEN: "fixture" };
  const run = (command, flags = []) => spawnSync(process.execPath, [...flags, fetchScript, command],
    { cwd, env, encoding: "utf8", timeout: 5000 });

  const missing = run("publish");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, failure);
  assert.doesNotMatch(missing.stderr, /Error: ENOENT/);

  const prepared = run("prepare", ["--import", "data:text/javascript," + encodeURIComponent(mock)]);
  assert.equal(prepared.status, 1);
  assert.match(prepared.stderr, /Fixture timeout/);
  assert.equal(prepared.stdout.trim().split("\n").length, 3);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, "artifacts", "complete.json"), "utf8")), { failed: true });

  await mkdir(join(cwd, "artifacts", "42"));
  const published = run("publish");
  assert.equal(published.status, 1);
  assert.match(published.stderr, failure);
  assert.doesNotMatch(published.stderr, /Error: ENOENT/);
});
