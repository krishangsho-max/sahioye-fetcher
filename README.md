# sahioye-fetcher

Steps 5 and 8 of the Sahioye pipeline. Node.js 24. Watch reports item URLs and titles to Muse Hub, which diffs them against `seen_items` and retains deferred items. Fetch leases `fetch_competitor` and title-change `refetch` tasks, archives the full response HTML for 90 days, gates the proposal with the snapshot and both data repository checks, and opens a data-only PR. The data importer derives `verified: false` for competitor values and preserves existing verified values with conflict output.

- `adapters/sarkariresult.mjs` defines the HTTP adapter and its fixture self-test. Requests are at least five seconds apart and capped at 30 per run. Redirects fail closed.
- `adapters/testbook.mjs` defines the Playwright adapter. It blocks images and fonts, spaces navigations five seconds apart, and allows ten pages per run with a 30-second page timeout. It reads embedded JSON-LD list, article and dataset data, with a table and heading fallback for details.
- `normalize/` and `ref/` resolve section-specific English and Hindi aliases and produce Format v1 partial cycles using the data repo exam catalog.
- `watch.mjs`, `fetch.mjs`, `hub.mjs`, and `data.mjs` implement the workflow entry points, Hub calls, and data gates.
- `test/fixtures/` contains six hand-written structural samples per adapter. Tests make no requests to either competitor.

## Verify

```sh
npm ci
npm test
npm run self_test
git clone https://github.com/krishangsho-max/sahioye-data-codex.git /tmp/sahioye-data-codex
npm run verify:data -- /tmp/sahioye-data-codex
```

The last command runs `checks/check-data-pr.mjs --base origin/main` and `checks/import-cycles.mjs --dry --inbox <sample-inbox> --content <data-worktree>/ref/content` on synthetic proposals from both adapters, including one that disagrees with a verified deadline.

## Owner setup

1. Create a GitHub App with repository **Contents: Read and write** and **Pull requests: Read and write**. Install it on the selected public Sahioye data repository. Set Actions variable `FETCHER_APP_ID` and secret `FETCHER_APP_PRIVATE_KEY` on the fetcher. Fetch mints a one-hour installation token scoped to the data repository. Watch reads the public catalog and uses the Hub worker token.
2. Set `DATA_REPOSITORY` to the full name of the selected data repository (for example `krishangsho-max/sahioye-data-codex`) and `DATA_REPOSITORY_NAME` to its short name.
3. Have a Muse Hub coordinator create the worker and save its returned token as `HUB_WORKER_TOKEN`. In Hub D1, set that agent's `kind` to `actions` and `check_interval_min` to `30`. Add one enabled competitor `sources` row per board with `adapter = 'sarkariresult'`, `mode = 'http'`, and the confirmed listing URL. Set the matching Actions variables `SSC_SOURCE_ID`, `RRB_SOURCE_ID`, `SSC_LIST_URL`, and `RRB_LIST_URL`. Set `HUB_MCP_URL` to the deployed HTTPS `/mcp` endpoint.
4. For Testbook, add an enabled competitor `sources` row per board with `adapter = 'testbook'` and `mode = 'browser'`. Set `TESTBOOK_SSC_SOURCE_ID` and `TESTBOOK_RRB_SOURCE_ID` to their Hub IDs. The default listings are `https://testbook.com/news/latest-ssc-jobs/` and `https://testbook.com/news/railway-jobs/`. Override them with `TESTBOOK_SSC_LIST_URL` and `TESTBOOK_RRB_LIST_URL` when needed. Watch reports both adapters in the same run, and Fetch opens gated proposals in validation order.
5. Set Actions variable `FETCHER_ENABLED` to `true` when the above setup is complete. Run Watch from `main` and confirm the subsequent Fetch run, data PR, and snapshot artifact. Both workflows also schedule every 30 minutes.

## Open contract questions

- Muse Hub PR #17 (`dc27a99`) worker `submit_result` records `artifact_run_id` and the field count. Its API has no inputs for `runs.snapshot_hash`, `runs.snippets`, `runs.field_sources`, or `runs.unmapped_labels`. The fetcher keeps those fields in artifact `run.json` and includes evidence in the Hub task result or notes. Which worker operation should persist the remaining columns?
- Which worker operation creates and assigns `schema_field` tasks, counts recurrences across records, and routes an unmatched exam? The watcher reports unmatched boards as skipped. Fuzzy matches on fetched records are staged as `schema_field` suggestions in the run artifact. A code task still needs a worker-accessible Hub contract.
- What are the agreed keys inside `fetch_official.official_links`, how is `missing_fields` enumerated, and which Hub operation enqueues the task after data publication? The artifact retains the adapter's three distinct link roles as handoff candidates. It does not enqueue the task or claim data has merged.
- How should worker-reported failures return a task to `fix` automatically? PR #17 puts a non-approved result into `submitted` for coordinator review. Crashed workers rely on Hub lease expiry.
- Fixtures validate the structural selectors offline. Confirm the mounted browser can reach the configured Testbook listings and detail pages in Actions. Format v1 requires `pdf_date`; a page with neither a mapped notification date nor a single explicit article timestamp fails the gate. The date parser accepts ISO, day-first numeric dates and English day-month-year dates.
