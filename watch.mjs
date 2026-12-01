import { list, match, meta, httpReader } from "./adapters/sarkariresult.mjs";
import { call } from "./hub.mjs";
import { exams } from "./data.mjs";

const catalog = await exams(process.env.DATA_CHECKOUT ?? "data");
const read = httpReader();
const pages = new Map();
for (const board of ["ssc", "rrb"]) {
  const source_id = process.env[board.toUpperCase() + "_SOURCE_ID"];
  const url = meta.list_urls[board];
  if (!url || !source_id) throw Error(`Configure the ${board} list URL and Hub source ID`);
  if (!pages.has(url)) pages.set(url, await read(url));
  const items = list(pages.get(url)).map(({ posted_at, ...item }) => ({
    ...item, ...(posted_at ? { posted_at } : {}), board: match(item, catalog)?.board ?? ""
  }));
  if (!items.length || items.length > 500) throw Error(`Unexpected ${board} listing size`);
  // Hub's URL-keyed seen_items table handles diffing and preserves deferred items.
  const result = await call("report_items", { source_id, items });
  console.log(board, result);
}
