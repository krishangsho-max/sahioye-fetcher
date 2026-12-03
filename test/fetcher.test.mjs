import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { httpReader, list, listReader, match, self_test } from "../adapters/sarkariresult.mjs";
import { normalize, assertEvidence, day } from "../normalize/cycle.mjs";
import { matchLabel } from "../normalize/labels.mjs";

const url = "https://www.sarkariresult.com/example/";
const item = { url, title: "SSC CGL 2099", board: "ssc" };
const catalog = [{ id: "ssc-cgl", name: { en: "SSC CGL", hi: "एसएससी सीजीएल" } }];
const fixture = name => readFile(new URL(`./fixtures/${name}.html`, import.meta.url), "utf8");
function output(html) {
  const run = { unmapped_labels: [], snippets: {}, field_sources: {} };
  return { ...normalize({ url, html }, item, catalog, run), run };
}

test("adapter structural fixtures", self_test);
test("HTTP requests are serialized and capped at 30", async () => {
  let elapsed = 0;
  const starts = [];
  const read = httpReader({
    now: () => elapsed, wait: async ms => { elapsed += ms; },
    request: async (_, options) => {
      assert.equal(options.redirect, "error");
      starts.push(elapsed);
      return new Response("<p>test</p>");
    }
  });
  await Promise.all(Array.from({ length: 30 }, () => read(url)));
  await assert.rejects(read(url), /Page limit/);
  await assert.rejects(read("https://sarkariresult.com.example.invalid/"), /host/);
  assert.deepEqual(starts, Array.from({ length: 30 }, (_, index) => index * 5000));
});

test("SarkariResult list reader uses browser HTML only after HTTP 403", async () => {
  const html = await fixture("list");
  const expected = JSON.parse(await readFile(new URL("./fixtures/list.json", import.meta.url), "utf8"));
  let status = 200;
  let browserStatus = 200;
  let navigations = 0;
  let closed = 0;
  const read = listReader({
    wait: async () => {},
    request: async () => new Response(status === 200 ? html : "Blocked", { status }),
    launch: async () => ({
      close: async () => { closed++; },
      newContext: async () => ({
        route: async () => {},
        close: async () => {},
        newPage: async () => ({
          goto: async href => {
            assert.equal(href, url);
            navigations++;
            return { ok: () => browserStatus === 200, status: () => browserStatus };
          },
          url: () => url,
          content: async () => html
        })
      })
    })
  });
  try {
    assert.deepEqual(list(await read(url)), expected.items);
    status = 500;
    await assert.rejects(read(url), /Source HTTP 500/);
    assert.equal(navigations, 0);

    status = 403;
    assert.deepEqual(list(await read(url)), expected.items);
    assert.equal(navigations, 1);

    browserStatus = 403;
    await assert.rejects(read(url), /Source HTTP 403/);
    assert.equal(navigations, 2);
  } finally {
    await read.close();
  }
  assert.equal(closed, 1);
});

test("matches catalog and same-section aliases, including Hindi", () => {
  assert.deepEqual(match({ title: "एसएससी सीजीएल 2099" }, catalog), { board: "ssc", exam_id: "ssc-cgl" });
  assert.equal(match({ title: "other CGL 2099" }, catalog), null);
  assert.equal(matchLabel("Vacancy Details", "कुल  पद!"), "vacancies.total");
  assert.equal(matchLabel("Application Fee", "कुल पद"), undefined);
});

test("fuzzy matches are suggestions; no fallback fields", async () => {
  const { file, suggestions, run } = output(await fixture("dates"));
  assert.equal(file.source_type, "competitor");
  assert.equal(file.documents[0].dates.length, 3);
  assert.deepEqual(run.unmapped_labels, ["Exam Dtae"]);
  assert.equal(suggestions[0].suggested_field, "exam");
  assert.deepEqual(file.extra_facts, []);
  assert.equal(run.snippets["documents[0].dates.apply-start.start"].includes("11/01/2099"), true);
});

test("rejects unsupported evidence, reversed dates, and numeric range violations", async () => {
  assert.throws(() => assertEvidence("abc", { x: "abcd" }), /missing/);
  assert.throws(() => day("31/02/2099"), /calendar/);
  const dates = await fixture("dates");
  assert.throws(() => output(dates.replace("09/02/2099", "09/01/2099")), /deadline/);
  assert.throws(() => output(dates.replaceAll("2099", "2098")), /missing from snapshot/);
  const numbers = await fixture("numbers");
  assert.throws(() => output(numbers.replace("₹125", "₹5001")), /range/);
  assert.throws(() => output(numbers.replace("1,250", "200,001")), /range/);
});

test("normalizes dates, age, fee, vacancies and official handoff URLs", async () => {
  const html = (await Promise.all(["dates", "age", "numbers", "links"].map(fixture))).join("\n");
  const { file, official_links } = output(html);
  const [doc] = file.documents;
  assert.equal(doc.dates[0].start, "2099-01-10");
  assert.deepEqual(doc.age, { min: 18, max: 27, as_on: "2099-08-01" });
  assert.equal(doc.fee.general, 125);
  assert.equal(doc.vacancies.total, 1250);
  assert.deepEqual(official_links, { apply_url: "https://ssc.gov.in/apply", notice: "https://ssc.gov.in/demo.pdf", official: "https://ssc.gov.in/" });
});
