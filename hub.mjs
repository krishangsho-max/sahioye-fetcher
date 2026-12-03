import { setTimeout as delay } from "node:timers/promises";

let id = 0;

export async function call(name, args = {}) {
  const { HUB_MCP_URL, HUB_WORKER_TOKEN } = process.env;
  if (!HUB_WORKER_TOKEN || !HUB_MCP_URL || new URL(HUB_MCP_URL).protocol !== "https:") {
    throw Error("Configure the HTTPS Hub MCP endpoint and worker token");
  }
  const attempts = name === "get_my_tasks" ? 3 : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      return await request(HUB_MCP_URL, HUB_WORKER_TOKEN, name, args);
    } catch (error) {
      if (error.name !== "TimeoutError" || attempt === attempts) throw error;
      await delay(250 * attempt);
    }
  }
}

async function request(url, token, name, args) {
  const requestId = ++id;
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name, arguments: args } })
  });
  if (!response.ok) throw Error(`Hub ${name}: HTTP ${response.status}`);
  const reply = await response.json();
  if (reply.id !== requestId || reply.error || reply.result?.isError || !reply.result?.structuredContent) {
    throw Error(`Hub rejected ${name}`);
  }
  return reply.result.structuredContent;
}
