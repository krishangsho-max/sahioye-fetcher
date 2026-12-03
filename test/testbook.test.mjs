import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as adapter from "../adapters/testbook.mjs";
import { normalize } from "../normalize/cycle.mjs";

const url = "https://testbook.com/news/example/";
const catalog = [
  { id: "ssc-cgl", name: { en: "SSC CGL", hi: "एसएससी सीजीएल" } },
  { id: "rrb-ntpc", name: { en: "RRB NTPC", hi: "आरआरबी एनटीपीसी" } }
];
const fixture = name => readFile(new URL(`./fixtures/testbook-${name}.html`, import.meta.url), "utf8");
const normalizeFixture = (html, title, board) => {
  const run = { unmapped_labels: [], snippets: {}, field_sources: {} };
  const { file } = normalize({ url, html }, { title, board }, catalog, run, adapter);
  return { file, run };
};

test("Testbook structural fixtures", adapter.self_test);

test("Testbook browser limits, navigation timeout and resource blocking", async () => {
  let elapsed = 0;
  let closed = 0;
  const starts = [];
  const read = adapter.browserReader({
    now: () => elapsed,
    wait: async ms => { elapsed += ms; },
    launch: async () => ({
      close: async () => { closed++; },
      newContext: async options => {
        assert.equal(options.serviceWorkers, "block");
        return {
          route: async (pattern, handle) => {
            assert.equal(pattern, "**/*");
            for (const type of ["image", "font", "document", "script"]) {
              const action = await handle({
                request: () => ({ resourceType: () => type }),
                abort: () => "abort",
                continue: () => "continue"
              });
              assert.equal(action, ["image", "font"].includes(type) ? "abort" : "continue");
            }
          },
          close: async () => {},
          newPage: async () => ({
            goto: async (href, options) => {
              assert.equal(href, url);
              assert.equal(options.timeout, 30000);
              starts.push(elapsed);
              return { ok: () => true };
            },
            url: () => url,
            content: async () => "<h1>Test</h1>"
          })
        };
      }
    })
  });
  try {
    await assert.rejects(read("https://testbook.com.example.invalid/"), /host/);
    await Promise.all(Array.from({ length: 10 }, () => read(url)));
    await assert.rejects(read(url), /Page limit/);
    assert.deepEqual(starts, Array.from({ length: 10 }, (_, index) => index * 5000));
  } finally {
    await read.close();
  }
  assert.equal(closed, 1);
});

test("normalizes Testbook data with the shared gate and omits paragraph and unmapped values", async () => {
  const html = await fixture("tables");
  const { file, run } = normalizeFixture(html, "SSC CGL 2099", "ssc");
  assert.equal(file.source_type, "competitor");
  assert.equal(file.version, 1);
  assert.deepEqual(run.unmapped_labels, ["Unmapped milestone"]);
  assert.deepEqual(file.documents[0].dates.map(date => [date.kind, date.start]),
    [["notification", "2099-01-10"], ["apply-start", "2099-01-11"], ["apply-end", "2099-02-09"]]);
  assert.throws(() => normalizeFixture(html, "SSC CGL 2098", "ssc"), /Value missing from snapshot/);
  const rrb = normalizeFixture(await fixture("rrb"), "RRB NTPC 2099", "rrb");
  assert.equal(rrb.file.cycle.id, "rrb-ntpc-cen-08-2099");
  assert.equal(rrb.file.documents[0].vacancies.total, 1250);
});

test("structured values require raw strings in the archived snapshot", async () => {
  const html = await fixture("structured");
  const { file } = normalizeFixture(html, "SSC CGL 2099", "ssc");
  assert.equal(file.documents[0].dates[0].start, "2099-01-11");
  assert.throws(() => normalizeFixture(html.replace("11th", "1\\u0031th"), "SSC CGL 2099", "ssc"),
    /Value missing from snapshot/);
});
