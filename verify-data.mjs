import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import * as testbook from "./adapters/testbook.mjs";
import { normalize } from "./normalize/cycle.mjs";
import { exams, gate } from "./data.mjs";

const data = resolve(process.argv[2] ?? "data");
const [dates, numbers, age] = await Promise.all(["dates", "numbers", "age"]
  .map(name => readFile(new URL(`./test/fixtures/${name}.html`, import.meta.url), "utf8")));
const url = "https://www.sarkariresult.com/example/";
const catalog = await exams(data);
const fileFor = (title, html) => normalize({ url, html }, { title, board: "ssc" }, catalog, {
  unmapped_labels: [], snippets: {}, field_sources: {}
}).file;
await gate(data, fileFor("SSC CGL 2099", dates + numbers + age), 1);

const jht = await readFile(resolve(data, "ref/content/ssc/cycles/ssc-jht-2026.json"), "utf8");
const base = JSON.parse(jht);
const verified = base.dates.find(date => date.kind === "apply-start" && date.verified);
assert.ok(verified, "Expected the SSC JHT verified application date in the data checkout");
const changed = verified.start === "2026-01-01" ? "2026-01-02" : "2026-01-01";
const sample = `<article><h1>SSC JHT 2026</h1><time datetime="2026-01-01"></time>
  <h2>Important Dates</h2><ul><li>Application Begin: ${changed}</li></ul></article>`;
const conflicts = await gate(data, fileFor("SSC JHT 2026", sample), 2);
assert.ok(conflicts.some(line => line.includes("kept") && line.includes("(verified)")));

const testbookHtml = await readFile(new URL("./test/fixtures/testbook-tables.html", import.meta.url), "utf8");
const testbookUrl = "https://testbook.com/news/example/";
const { file: testbookFile } = normalize({ url: testbookUrl, html: testbookHtml },
  { title: "SSC CGL 2099", board: "ssc" }, catalog,
  { unmapped_labels: [], snippets: {}, field_sources: {} }, testbook);
await gate(data, testbookFile, 3, testbook.meta.id);
