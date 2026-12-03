import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { call } from "./hub.mjs";
import { adapters, reader, sources } from "./adapters/index.mjs";
import { InvalidRecord, normalize } from "./normalize/cycle.mjs";
import { dataPath, exams, gate, git } from "./data.mjs";

const data = resolve(process.env.DATA_CHECKOUT ?? "data");
const artifacts = resolve("artifacts");
const artifact_run_id = process.env.GITHUB_RUN_ID;
const save = (dir, name, value) => writeFile(join(dir, name), JSON.stringify(value, null, 2) + "\n");
const fetchFailed = "A fetch failed. No data PRs opened for this run.";

function requireRunId() {
  if (!/^\d+$/.test(artifact_run_id ?? "")) throw Error("GITHUB_RUN_ID is required");
}

async function prepare() {
  let failed = true;
  try {
    requireRunId();
    failed = await prepareTasks();
  } finally {
    await mkdir(artifacts, { recursive: true });
    await save(artifacts, "complete.json", { failed });
  }
  if (failed) process.exitCode = 1;
}

async function prepareTasks() {
  const catalog = await exams(data);
  const { open_tasks } = await call("get_my_tasks");
  const tasks = open_tasks.filter(task => ["fetch_competitor", "refetch"].includes(task.type) &&
    Number.isSafeInteger(task.id) && task.id > 0 && task.status !== "working");
  let failed = false;
  let readyOrder = 0;

  async function prepareTask(task, adapter, read) {
    const dir = join(artifacts, String(task.id));
    await mkdir(dir, { recursive: true });
    const started = await call("start_task", { task_id: task.id });
    const run = {
      task_id: task.id, source_id: task.source_id, adapter: adapter.meta.id,
      started_at: new Date().toISOString(), artifact_run_id,
      unmapped_labels: [], snippets: {}, field_sources: {}, fields_found: 0
    };
    try {
      const page = await read(task.payload.url);
      await writeFile(join(dir, "snapshot.html"), page.html);
      run.snapshot_hash = createHash("sha256").update(page.html).digest("hex");
      const { file, suggestions, official_links } = normalize(page, task.payload, catalog, run, adapter);
      const conflicts = await gate(data, file, task.id, adapter.meta.id);
      const board = task.payload.board;
      const record_id = file.cycle.id;
      // Store the plan-defined handoff values with the run until the Hub exposes worker task creation.
      await save(dir, "handoff.json", { schema_field: suggestions, fetch_official: { record_id, official_links, board }, conflicts });
      run.ready_order = readyOrder++;
      await save(dir, "proposal.json", { file, item: task.payload, url: page.url, lease_until: started.lease_until });
      run.status = "success";
    } catch (error) {
      console.error(`Task ${task.id}: ${error.message}`);
      run.status = "failed";
      const invalid = error instanceof InvalidRecord;
      run.error_code = invalid ? "invalid_record" : "fetch_failed";
      if (!invalid) failed = true;
    } finally {
      run.ended_at = new Date().toISOString();
      await save(dir, "run.json", run);
    }
  }
  const groups = await Promise.allSettled(adapters.map(async adapter => {
    const ids = new Set(sources(adapter).map(source => source.source_id).filter(Boolean));
    const read = reader(adapter);
    try {
      for (const task of tasks.filter(task => ids.has(task.source_id)).slice(0, adapter.meta.max_pages)) {
        await prepareTask(task, adapter, read);
      }
    } finally {
      await read.close?.();
    }
  }));
  for (const result of groups) {
    if (result.status === "rejected") {
      console.error(result.reason);
      failed = true;
    }
  }
  return failed;
}

async function publish() {
  const complete = await readFile(join(artifacts, "complete.json"), "utf8").catch(error => {
    if (error.code === "ENOENT") throw Error(fetchFailed);
    throw error;
  });
  const { failed } = JSON.parse(complete);
  let runs;
  try {
    requireRunId();
    runs = await reportFailures(failed);
  } catch (error) {
    if (failed) throw Error(fetchFailed, { cause: error });
    throw error;
  }
  if (failed) throw Error(fetchFailed);

  // Recheck all proposals before the first write to GitHub.
  await publishProposals(runs);
}

async function reportFailures(failed) {
  const dirs = (await readdir(artifacts)).filter(name => /^\d+$/.test(name)).sort((a, b) => Number(a) - Number(b));
  const runs = (await Promise.all(dirs.map(async name => {
    const dir = join(artifacts, name);
    try {
      return { dir, run: JSON.parse(await readFile(join(dir, "run.json"), "utf8")) };
    } catch (error) {
      if (failed && error.code === "ENOENT") return null;
      throw error;
    }
  }))).filter(Boolean);
  for (const { run } of runs.filter(({ run }) => run.status === "failed")) {
    await call("submit_result", {
      task_id: run.task_id, result: JSON.stringify(run), error_code: run.error_code,
      fields_found: run.fields_found, artifact_run_id
    });
  }
  return runs;
}

async function publishProposals(runs) {
  git(data, "fetch", "origin", "main:refs/remotes/origin/main");
  const ready = [];
  const catalog = await exams(data);
  for (const { dir, run } of runs.filter(({ run }) => run.status === "success").sort((a, b) => a.run.ready_order - b.run.ready_order)) {
    const { file, item, url, lease_until } = JSON.parse(await readFile(join(dir, "proposal.json"), "utf8"));
    const html = await readFile(join(dir, "snapshot.html"), "utf8");
    const adapter = adapters.find(entry => entry.meta.id === run.adapter);
    if (!adapter) throw Error("Unexpected proposal adapter");
    const recalculated = normalize({ url, html }, item, catalog, {
      unmapped_labels: [], snippets: {}, field_sources: {}
    }, adapter);
    if (createHash("sha256").update(html).digest("hex") !== run.snapshot_hash ||
        JSON.stringify(file) !== JSON.stringify(recalculated.file)) throw Error("Proposal evidence changed");
    await gate(data, file, run.task_id, run.adapter);
    ready.push({ dir, run, file, lease_until });
  }

  for (const { dir, run, file, lease_until } of ready) {
    if (!(Date.parse(lease_until) > Date.now())) throw Error(`Task ${run.task_id} lease expired`);
    const branch = `fetcher/task-${run.task_id}`;
    const path = dataPath(file, run.task_id, run.adapter);
    const repository = process.env.DATA_REPOSITORY;
    if (!/^krishangsho-max\/sahioye-data-(?:codex|arena|antigravity)$/.test(repository ?? "")) {
      throw Error("Configure one of the plan’s data repositories");
    }
    const content = JSON.stringify(file, null, 2);
    const gh = (...args) => execFileSync("gh", args, { cwd: data, encoding: "utf8" }).trim();
    const existing = JSON.parse(gh("pr", "list", "--repo", repository, "--head", branch,
      "--state", "all", "--json", "number,url,state"));
    const prior = existing.find(pr => pr.state !== "CLOSED");
    let pr_url = prior?.url;
    if (prior) {
      git(data, "fetch", "origin", `refs/pull/${prior.number}/head`);
      if (git(data, "show", `FETCH_HEAD:${path}`) !== content) throw Error("Existing task PR differs");
    } else {
      git(data, "checkout", "--detach", "origin/main");
      await mkdir(join(data, "cycles"), { recursive: true });
      await writeFile(join(data, path), content + "\n");
      git(data, "add", "--", path);
      git(data, "-c", "user.name=Sahioye Fetcher", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "commit", "-m", `Fetch ${file.cycle.id}`);
      const tracked = git(data, "ls-remote", "origin", `refs/heads/${branch}`);
      if (tracked) {
        git(data, "fetch", "origin", `refs/heads/${branch}`);
        if (git(data, "show", `FETCH_HEAD:${path}`) !== content) throw Error("Existing task branch differs");
      } else {
        git(data, "push", "origin", `HEAD:refs/heads/${branch}`);
      }
      const { conflicts } = JSON.parse(await readFile(join(dir, "handoff.json"), "utf8"));
      pr_url = gh("pr", "create", "--repo", repository, "--base", "main", "--head", branch,
        "--title", `Fetch ${file.cycle.id}`, "--body", [
          "Tentative competitor values. Format v1 and snapshot gates passed.",
          `Actions run: ${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${artifact_run_id}`,
          ...conflicts
        ].join("\n\n"));
    }
    const handoff = JSON.parse(await readFile(join(dir, "handoff.json"), "utf8"));
    await call("submit_result", {
      task_id: run.task_id, fields_found: run.fields_found, artifact_run_id, deploy_ok: true,
      result: JSON.stringify({ record_id: file.cycle.id, pr_url, fields_found: run.fields_found,
        unmapped_labels: run.unmapped_labels, deploy_ok: true }),
      notes: JSON.stringify({ snapshot_hash: run.snapshot_hash, snippets: run.snippets, ...handoff })
    });
  }
}

if (process.argv[2] === "prepare") await prepare();
else if (process.argv[2] === "publish") await publish();
else throw Error("Expected prepare or publish");
