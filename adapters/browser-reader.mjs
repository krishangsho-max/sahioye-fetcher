import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";

export function browserReader(meta, sourceUrl, { launch = () => chromium.launch(), wait = sleep, now = () => performance.now() } = {}) {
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
          timer = setTimeout(() => reject(Error(`${meta.id} page timed out`)), meta.timeout_ms);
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
