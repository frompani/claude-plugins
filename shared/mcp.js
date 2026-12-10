// Minimal MCP stdio server, shared by the rf-* plugins.
//
// Zero dependencies: newline-delimited JSON-RPC 2.0 over stdio, built only on
// Node's standard library (Node >= 18 for global fetch). No npm install needed.
//
// The source of truth is shared/mcp.js; each plugin carries a copy in
// server/mcp.js because an installed plugin only sees its own folder.
// After changing it run: node scripts/sync-shared.mjs

import { createInterface } from "node:readline";

export function serve({ name, version, instructions, tools }) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    try {
      let result;
      switch (method) {
        case "initialize":
          result = {
            protocolVersion: params?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name, version },
            ...(instructions ? { instructions } : {}),
          };
          break;
        case "ping":
          result = {};
          break;
        case "tools/list":
          result = {
            // tool.write: undefined = read only, "create" = adds data, "update" = changes existing data
            tools: tools.map(({ name, description, inputSchema, write }) => ({
              name,
              description,
              inputSchema,
              annotations: write
                ? { readOnlyHint: false, destructiveHint: write === "update", idempotentHint: false, openWorldHint: true }
                : { readOnlyHint: true, openWorldHint: true },
            })),
          };
          break;
        case "tools/call": {
          const tool = byName.get(params?.name);
          if (!tool) throw Object.assign(new Error(`Unknown tool: ${params?.name}`), { code: -32602 });
          try {
            const out = await tool.handler(params.arguments ?? {});
            const text = typeof out === "string" ? out : JSON.stringify(out, null, 2);
            result = { content: [{ type: "text", text: truncate(text) }] };
          } catch (err) {
            result = { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true };
          }
          break;
        }
        default:
          if (!isRequest) return; // notifications: initialized, cancelled, ...
          throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
      }
      if (isRequest) send({ jsonrpc: "2.0", id, result });
    } catch (err) {
      if (isRequest) send({ jsonrpc: "2.0", id, error: { code: err.code ?? -32603, message: err.message } });
    }
  });
  rl.on("close", () => process.exit(0));
}

// Base URL from the environment, without trailing slash. Checked at call time,
// so an unconfigured plugin still starts and explains what is missing.
export function baseUrl(envName) {
  const v = (process.env[envName] ?? "").trim();
  if (!v || v.includes("${")) {
    throw new Error(`${envName} non impostato: configura il plugin con /plugin configure`);
  }
  return v.replace(/\/+$/, "");
}

export function secret(envName) {
  const v = (process.env[envName] ?? "").trim();
  if (!v || v.includes("${")) {
    throw new Error(`${envName} non impostato: configura il plugin con /plugin configure`);
  }
  return v;
}

// HTTP request (any method, optional JSON body) returning parsed JSON.
// Never puts credentials in error messages.
export async function httpJson(url, { method = "GET", headers = {}, body, timeoutMs = 30000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const detail =
      data && typeof data === "object"
        ? data.error_human || data.error?.message || data.error || data.message || JSON.stringify(data)
        : String(data ?? "").slice(0, 300);
    throw new Error(`HTTP ${res.status} ${res.statusText} su ${method} ${new URL(url).pathname}: ${detail}`);
  }
  if (typeof data === "string") {
    throw new Error(`Risposta non JSON da ${new URL(url).pathname} (URL del plugin corretto?): ${data.slice(0, 200)}`);
  }
  return data;
}

// GET returning the raw Response (for text exports and attachments).
export async function httpRaw(url, { headers = {}, timeoutMs = 60000 } = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    const t = (await res.text()).slice(0, 300);
    throw new Error(`HTTP ${res.status} ${res.statusText} su GET ${new URL(url).pathname}: ${t}`);
  }
  return res;
}

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  agrave: "à", aacute: "á", egrave: "è", eacute: "é", igrave: "ì", iacute: "í",
  ograve: "ò", oacute: "ó", ugrave: "ù", uacute: "ú", ccedil: "ç", ntilde: "ñ",
  auml: "ä", ouml: "ö", uuml: "ü", szlig: "ß",
  euro: "€", deg: "°", copy: "©", reg: "®", trade: "™", hellip: "…", middot: "·",
  laquo: "«", raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  ndash: "–", mdash: "—", bull: "•", times: "×",
};

// Upper-case variants (&Egrave; -> È); lookup is case-sensitive for these.
for (const [k, v] of Object.entries({ ...ENTITIES })) {
  if (v.length === 1 && v.toUpperCase() !== v) ENTITIES[k[0].toUpperCase() + k.slice(1)] = v.toUpperCase();
}

// Rough HTML -> plain text, good enough for ticket bodies and search previews.
export function htmlToText(html) {
  if (!html) return "";
  return String(html)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
      if (e[0] === "#") {
        const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function truncate(s, max = 80000) {
  return s.length <= max ? s : s.slice(0, max) + `\n\n[... troncato: ${s.length - max} caratteri non mostrati]`;
}

export function clampInt(v, def, min, max) {
  const n = Number.parseInt(v ?? def, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
}
