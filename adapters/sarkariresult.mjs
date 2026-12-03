import { load } from "cheerio";
import { readFile, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import aliases from "../ref/exam-aliases.json" with { type: "json" };
import { browserReader } from "./browser-reader.mjs";
import { normalizeLabel, matchLabel } from "../normalize/labels.mjs";

export const meta = {
  id: "sarkariresult", hosts: ["sarkariresult.com", "sarkariresults.org.in"], mode: "http",
  list_urls: { ssc: process.env.SSC_LIST_URL, rrb: process.env.RRB_LIST_URL },
  interval_ms: 5000, max_pages: 30, timeout_ms: 30000
};

export function canonicalUrl(value, base) {
  const url = new URL(value, base);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) throw Error("Invalid web URL");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href;
}

function sourceUrl(value, base) {
  const href = canonicalUrl(value, base);
  const { hostname } = new URL(href);
  if (!meta.hosts.some(host => hostname === host || hostname.endsWith("." + host))) throw Error("Unexpected source host");
  return href;
}

export function httpReader({ request = fetch, wait = sleep, now = () => performance.now(), onForbidden } = {}) {
  let remaining = meta.max_pages;
  let last = -Infinity;
  let queue = Promise.resolve();
  return value => {
    const read = queue.then(async () => {
      const url = sourceUrl(value);
      if (remaining === 0) throw Error("Page limit reached");
      remaining--;
      await wait(Math.max(0, Math.ceil(last + meta.interval_ms - now())));
      last = now();
      const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(20000) });
      if (response.status === 403 && onForbidden) {
        await response.body?.cancel();
        await wait(Math.max(0, Math.ceil(last + meta.interval_ms - now())));
        try {
          return await onForbidden(url);
        } finally {
          last = now();
        }
      }
      if (!response.ok) throw Error(`Source HTTP ${response.status}`);
      return { url, html: await response.text() };
    });
    queue = read.catch(() => {});
    return read;
  };
}

export function listReader({ launch, ...options } = {}) {
  const browser = browserReader(meta, sourceUrl, { ...options, launch });
  const read = httpReader({ ...options, onForbidden: browser });
  read.close = browser.close;
  return read;
}

const text = node => node.text().replace(/\s+/g, " ").trim();
const sections = ["Important Dates", "Application Fee", "Age Limit", "Vacancy Details", "Important Links"];

export function list(page) {
  const $ = load(page.html);
  const items = new Map();
  $("li > a[href], article h2 a[href], article h3 a[href]").each((_, element) => {
    const anchor = $(element);
    const title = text(anchor);
    if (!title) return;
    try {
      const url = sourceUrl(anchor.attr("href"), page.url);
      if (url === page.url) return;
      const posted_at = anchor.closest("li,article").find("time[datetime]").first().attr("datetime") ?? null;
      items.set(url, { url, title, posted_at });
    } catch {
      // External links are outside the adapter.
    }
  });
  return [...items.values()];
}

export function match(item, exams) {
  const title = " " + normalizeLabel(item.title) + " ";
  const candidates = exams.filter(exam => {
    const board = exam.id.split("-")[0];
    return [exam.id, exam.name.en, exam.name.hi, ...aliases[exam.id] ?? []].some(alias => {
      const key = normalizeLabel(alias);
      return key.split(" ").length > 1 && title.includes(" " + key + " ") &&
        (board === "ssc" || board === "rrb");
    });
  });
  if (candidates.length !== 1) return null;
  return { board: candidates[0].id.split("-")[0], exam_id: candidates[0].id };
}

export function parse(page) {
  const $ = load(page.html);
  $("script,style,template").remove();
  const triples = [];
  const links = {};
  const evidence = [];
  let section;
  $("h1,h2,h3,h4,li,tr,time[datetime]").each((_, el) => {
    const node = $(el);
    const content = text(node);
    if (el.name === "time") {
      evidence.push(node.attr("datetime"));
      return;
    }
    if (/^h[1-4]$/.test(el.name) || el.name === "tr") {
      const heading = el.name === "tr" ? text(node.children("th,td").first()) : content;
      const matched = sections.find(name => normalizeLabel(heading) === normalizeLabel(name));
      if (matched || /^h[1-4]$/.test(el.name)) {
        section = matched;
        return;
      }
    }
    if (!section || node.find("li,tr,h1,h2,h3,h4").length) return;
    const cells = node.children("td,th");
    if (section === "Important Links" && cells.length === 2) {
      const field = matchLabel(section, text(cells.first()));
      const href = cells.last().find("a[href]").attr("href");
      if (!field && href) triples.push({ section, label: text(cells.first()), raw_value: href });
      if (field && href) {
        try {
          const url = canonicalUrl(href, page.url);
          if (links[field] && links[field] !== url) links[field] = null;
          else if (!(field in links)) links[field] = url;
        } catch {
          // A malformed link is not evidence for an official task.
        }
      }
      if (href) evidence.push(href);
      return;
    }
    const split = content.indexOf(":");
    if (cells.length !== 2 && (el.name !== "li" || split < 1)) return;
    const label = cells.length === 2 ? text(cells.first()) : content.slice(0, split).trim();
    const raw_value = cells.length === 2 ? text(cells.last()) : content.slice(split + 1).trim();
    if (label && raw_value) triples.push({ section, label, raw_value });
  });
  return { triples, links, timestamps: $("article time[datetime], main time[datetime]").map((_, el) => $(el).attr("datetime")).get(),
    snapshotText: [text($("body")), ...evidence].join("\n") };
}

export async function self_test() {
  const dir = new URL("../test/fixtures/", import.meta.url);
  const files = (await readdir(dir)).filter(file => file.endsWith(".html") && !file.startsWith("testbook-"));
  assert.ok(files.length >= 5);
  for (const file of files) {
    const page = { url: "https://www.sarkariresult.com/example/", html: await readFile(new URL(file, dir), "utf8") };
    const parsed = parse(page);
    const expected = JSON.parse(await readFile(new URL(file.replace(/\.html$/, ".json"), dir), "utf8"));
    assert.deepEqual({ triples: parsed.triples, links: parsed.links, items: list(page) }, expected, file);
  }
  return files.length;
}
