import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { load } from "cheerio";
import { chromium } from "playwright";
import { canonicalUrl, match } from "./sarkariresult.mjs";
import labels from "../ref/labels.json" with { type: "json" };
import { matchLabel, normalizeLabel } from "../normalize/labels.mjs";

export { match };
export const meta = {
  id: "testbook", hosts: ["testbook.com"], mode: "browser",
  list_urls: {
    ssc: process.env.TESTBOOK_SSC_LIST_URL || "https://testbook.com/news/latest-ssc-jobs/",
    rrb: process.env.TESTBOOK_RRB_LIST_URL || "https://testbook.com/news/railway-jobs/"
  },
  interval_ms: 5000, max_pages: 10, timeout_ms: 30000
};

function sourceUrl(value, base) {
  const href = canonicalUrl(value, base);
  const { hostname } = new URL(href);
  if (!meta.hosts.some(host => hostname === host || hostname.endsWith("." + host))) throw Error("Unexpected source host");
  return href;
}

export function browserReader({ launch = () => chromium.launch(), wait = sleep, now = () => performance.now() } = {}) {
  let browser;
  let remaining = meta.max_pages;
  let last = -Infinity;
  let queue = Promise.resolve();
  const read = value => {
    const result = queue.then(async () => {
      const url = sourceUrl(value);
      if (!remaining) throw Error("Page limit reached");
      remaining--;
      browser ??= await launch();
      await wait(Math.max(0, Math.ceil(last + meta.interval_ms - now())));
      const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
      let timer;
      try {
        await context.route("**/*", route =>
          ["image", "font"].includes(route.request().resourceType()) ? route.abort() : route.continue());
        const page = await context.newPage();
        last = now();
        const capture = async () => {
          const response = await page.goto(url, { timeout: meta.timeout_ms, waitUntil: "load" });
          if (!response?.ok()) throw Error(`Source HTTP ${response?.status()}`);
          const finalUrl = sourceUrl(page.url());
          return { url: finalUrl, html: await page.content() };
        };
        return await Promise.race([capture(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("Testbook page timed out")), meta.timeout_ms);
        })]);
      } finally {
        clearTimeout(timer);
        await context.close();
      }
    });
    queue = result.catch(() => {});
    return result;
  };
  read.close = async () => {
    await queue;
    await browser?.close();
  };
  return read;
}

const clean = value => value.replace(/\s+/g, " ").trim();
const text = node => clean(node.text());
const articleTypes = new Set(["Article", "NewsArticle", "BlogPosting"]);

function embedded($) {
  const scripts = $('script[type="application/ld+json"]').map((_, el) => $(el).text()).get();
  const nodes = [];
  function visit(data) {
    if (Array.isArray(data)) return data.forEach(visit);
    if (!data || typeof data !== "object") return;
    nodes.push(data);
    visit(data["@graph"]);
    visit(data.mainEntity);
  }
  for (const script of scripts) {
    try { visit(JSON.parse(script)); } catch { /* Malformed JSON-LD is unusable. */ }
  }
  return { scripts, nodes };
}

export function list(page) {
  const $ = load(page.html);
  const items = new Map();
  const add = (href, title, posted_at) => {
    if (typeof href !== "string" || typeof title !== "string" || !clean(title)) return;
    try {
      const url = sourceUrl(href, page.url);
      if (url !== page.url && !items.has(url)) {
        items.set(url, { url, title: clean(title), posted_at: typeof posted_at === "string" ? posted_at : null });
      }
    } catch { /* External or malformed links are outside the adapter. */ }
  };
  const { nodes } = embedded($);
  for (const node of nodes) {
    if (node["@type"] !== "ItemList" || !Array.isArray(node.itemListElement)) continue;
    for (const entry of node.itemListElement) {
      const item = entry?.item ?? entry;
      add(item?.url ?? item?.["@id"] ?? entry?.url, item?.headline ?? item?.name, item?.datePublished);
    }
  }
  if (items.size) return [...items.values()];
  $("nav,footer,aside").remove();
  $(
    "h2 a[href], h3 a[href], a[href]:has(> h2, > h3), " +
    "main li a[href], main p a[href], article li a[href], article p a[href], " +
    "a.tb-ssc-link[href], div.tb-rail-item a[href]"
  ).each((_, el) => {
    const anchor = $(el);
    const href = anchor.attr("href");
    try {
      if (!/^\/news\/[^/]+\/?$/.test(new URL(href, page.url).pathname)) return;
    } catch { return; }
    const card = anchor.closest("article, li");
    const heading = anchor.children("h2,h3").first();
    add(href, text(heading.length ? heading : anchor).replace(/^›\s*/, ""),
      card.find("time[datetime]").first().attr("datetime"));
  });
  return [...items.values()];
}

const sectionNames = Object.keys(labels);
function sectionFor(heading) {
  const key = normalizeLabel(heading).replace(/\b20\d{2}\b/g, "").replace(/ +/g, " ").trim();
  const titles = [
    ["Important Dates", /(?:^| )(?:important dates|recruitment dates|application dates|exam dates)$/],
    ["Application Fee", /(?:^| )application fees?$/],
    ["Age Limit", /(?:^| )age limit$/],
    ["Vacancy Details", /(?:^| )vacanc(?:y|ies)(?: details)?$/],
    ["Important Links", /(?:^| )important links$/],
    ["Recruitment Overview", /(?:^| )(?:overview|highlights)$/]
  ];
  return sectionNames.find(section => normalizeLabel(section) === key) ??
    titles.find(([, pattern]) => pattern.test(key))?.[0];
}

export function parse(page) {
  const $ = load(page.html);
  const { scripts, nodes } = embedded($);
  const triples = [];
  const links = {};
  const hrefs = [];
  const timestamps = nodes.filter(node => articleTypes.has(node["@type"]))
    .map(node => node.datePublished).filter(value => typeof value === "string" && value);
  if (!timestamps.length) {
    timestamps.push(...$('meta[property="article:published_time"][content], meta[itemprop="datePublished"][content]')
      .map((_, el) => $(el).attr("content")).get());
  }
  const add = (section, label, raw_value) => {
    if (typeof label !== "string" || !label ||
        typeof raw_value !== "string" || !raw_value) return;
    const field = section === "Important Links" ? matchLabel(section, label) : undefined;
    if (!field) {
      triples.push({ section, label, raw_value });
      return;
    }
    if (!/^(?:https?:\/\/|\/)/i.test(raw_value)) return;
    try {
      const url = canonicalUrl(raw_value, page.url);
      if (!(field in links)) links[field] = url;
      else if (links[field] !== url) links[field] = null;
    } catch { /* A malformed link is unusable. */ }
  };

  // Schema.org Dataset PropertyValue groups carry section names and exact source labels.
  for (const node of nodes) {
    if (node["@type"] !== "Dataset" || !Array.isArray(node.variableMeasured)) continue;
    for (const property of node.variableMeasured) {
      if (property?.["@type"] !== "PropertyValue") continue;
      const section = sectionFor(typeof node.name === "string" ? node.name : "") ?? node.name;
      const value = typeof property.value === "number" ? String(property.value) : property.value;
      if (typeof section === "string") add(section, property.name, value);
    }
  }

  $("script,style,template,nav,footer,aside,p,del,s,strike").remove();
  const article = $("article:has(h1)").first();
  const root = article.length ? article : $("main").first();
  const scope = root.length ? root : $("body");
  if (!triples.length && !Object.keys(links).length) {
    const headings = [];
    scope.find("h1,h2,h3,h4,h5,h6,table").each((_, el) => {
      const node = $(el);
      if (node.parents("table").length) return;
      if (el.name !== "table") {
        const heading = text(node);
        const level = Number(el.name[1]);
        while (headings.at(-1)?.level >= level) headings.pop();
        const colon = heading.indexOf(":");
        const group = sectionFor(headings.at(-1)?.text ?? "");
        if (group && colon > 0) {
          add(group, heading.slice(0, colon).trim(), heading.slice(colon + 1).trim());
        } else {
          headings.push({ level, text: heading });
        }
        return;
      }
      const title = text(node.children("caption")) || headings.at(-1)?.text;
      const section = sectionFor(title ?? "");
      node.find("tr").each((_, row) => {
        if ($(row).closest("table").get(0) !== el) return;
        const cells = $(row).children("th,td");
        if (cells.length !== 2 || !cells.last().is("td") || cells.is("[colspan],[rowspan]")) return;
        const label = text(cells.first());
        const href = section === "Important Links" ? cells.last().find("a[href]") : null;
        if (href?.length > 1) return;
        const value = href?.attr("href") ?? text(cells.last());
        if (href?.length) hrefs.push(value);
        add(section ?? title ?? "", label, value);
      });
    });
  }
  return { triples, links, timestamps, snapshotText: [text(scope), ...scripts, ...hrefs, ...$("meta[content]").map((_, el) => $(el).attr("content")).get()].join("\n") };
}

export async function self_test() {
  const dir = new URL("../test/fixtures/", import.meta.url);
  const files = (await readdir(dir)).filter(file => /^testbook-.*\.html$/.test(file));
  assert.ok(files.length >= 5);
  for (const file of files) {
    const page = { url: "https://testbook.com/news/", html: await readFile(new URL(file, dir), "utf8") };
    const { triples, links, timestamps } = parse(page);
    const expected = JSON.parse(await readFile(new URL(file.replace(/\.html$/, ".json"), dir), "utf8"));
    assert.deepEqual({ triples, links, timestamps, items: list(page) }, expected, file);
  }
  return files.length;
}
