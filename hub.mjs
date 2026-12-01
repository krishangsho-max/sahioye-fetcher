let id = 0;

export async function call(name, args = {}) {
  const { HUB_MCP_URL, HUB_WORKER_TOKEN } = process.env;
  if (!HUB_WORKER_TOKEN || !HUB_MCP_URL || new URL(HUB_MCP_URL).protocol !== "https:") {
    throw Error("Configure the HTTPS Hub MCP endpoint and worker token");
  }
  const requestId = ++id;
  const response = await fetch(HUB_MCP_URL, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { authorization: `Bearer ${HUB_WORKER_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name, arguments: args } })
  });
  if (!response.ok) throw Error(`Hub ${name}: HTTP ${response.status}`);
  const reply = await response.json();
  if (reply.id !== requestId || reply.error || reply.result?.isError || !reply.result?.structuredContent) {
    throw Error(`Hub rejected ${name}`);
  }
  return reply.result.structuredContent;
}
