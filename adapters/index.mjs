import * as sarkariresult from "./sarkariresult.mjs";
import * as testbook from "./testbook.mjs";

export const adapters = [sarkariresult, testbook];

export function sources(adapter) {
  const prefix = adapter.meta.id === "testbook" ? "TESTBOOK_" : "";
  return Object.entries(adapter.meta.list_urls).map(([board, url]) => ({
    board, url, source_id: process.env[`${prefix}${board.toUpperCase()}_SOURCE_ID`]
  }));
}

export function reader(adapter) {
  return adapter.meta.mode === "browser" ? adapter.browserReader() : adapter.httpReader();
}
