import { adapters, reader, sources } from "./adapters/index.mjs";
import { call } from "./hub.mjs";
import { exams } from "./data.mjs";

const catalog = await exams(process.env.DATA_CHECKOUT ?? "data");

async function collect(adapter) {
  const configured = sources(adapter);
  if (adapter.meta.mode === "browser" && configured.every(source => !source.source_id)) return [];
  const read = adapter.listReader?.() ?? reader(adapter);
  const pages = new Map();
  try {
    const reports = [];
    for (const { board, source_id, url } of configured) {
      if (!url || !source_id) throw Error(`Configure the ${adapter.meta.id} ${board} list URL and Hub source ID`);
      if (!pages.has(url)) pages.set(url, await read(url));
      const items = adapter.list(pages.get(url)).map(({ posted_at, ...item }) => ({
        ...item, ...(posted_at ? { posted_at } : {}), board: adapter.match(item, catalog)?.board ?? ""
      }));
      if (!items.length || items.length > 500) throw Error(`Unexpected ${adapter.meta.id} ${board} listing size`);
      reports.push({ source_id, items });
    }
    return reports;
  } finally {
    await read.close?.();
  }
}

// Gather listings in parallel and submit all source reports together. Hub diffs by URL.
const listings = await Promise.allSettled(adapters.map(collect));
const reports = listings.flatMap(result => result.status === "fulfilled" ? result.value : []);
const submitted = await Promise.allSettled(reports.map(async report => {
  console.log(report.source_id, await call("report_items", report));
}));
const errors = [...listings, ...submitted].filter(result => result.status === "rejected").map(result => result.reason);
if (errors.length) throw new AggregateError(errors, "Watch failed");
