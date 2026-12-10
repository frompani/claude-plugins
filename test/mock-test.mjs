// Offline test: runs each MCP server against a local mock of the three APIs.
// Checks the MCP handshake, every tool, auth headers, the requests sent by the
// write tools, and that read tools only read (GET, or a GraphQL query).
//   node test/mock-test.mjs

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const seen = [];
let currentTool = null;
let lastWikiUpdate = null;

const json = (res, code, body) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    seen.push({ tool: currentTool, method: req.method, path: p, auth: req.headers.authorization, body });

    // ---- Zammad
    if (p.startsWith("/zammad/")) {
      if (req.headers.authorization !== "Token token=ZTOK") return json(res, 401, { error: "auth" });
      const z = p.slice("/zammad/api/v1".length);
      const ticket = { id: 7, number: "25001", title: "VPN non va", state: "open", priority: "2 normal", group: "Users", owner: "-", customer: "a@b.it", created_at: "2026-12-01", updated_at: "2026-12-02", article_count: 2 };
      if (req.method === "POST" && z === "/tickets") return json(res, 201, { id: 8, number: "25002", title: JSON.parse(body).title });
      if (req.method === "PUT" && z === "/tickets/7") return json(res, 200, { ...ticket, ...JSON.parse(body) });
      if (req.method === "POST" && z === "/ticket_articles") return json(res, 201, { id: 3, internal: JSON.parse(body).internal });
      if (req.method === "POST" && z === "/tags/add") return json(res, 200, true);
      if (req.method === "DELETE" && z === "/tags/remove") return json(res, 200, true);
      if (z === "/groups") return json(res, 200, [{ name: "Users", active: true }, { name: "Old", active: false }]);
      if (z === "/ticket_states") return json(res, 200, [{ name: "open" }, { name: "closed" }]);
      if (z === "/ticket_priorities") return json(res, 200, [{ name: "2 normal" }]);
      if (z === "/tickets/search") return json(res, 200, u.searchParams.get("query") === "number:99999" ? [] : [ticket]);
      if (z === "/tickets/7") return json(res, 200, ticket);
      if (z === "/tags") return json(res, 200, { tags: ["vpn"] });
      if (z === "/ticket_articles/by_ticket/7")
        return json(res, 200, [
          { id: 1, created_at: "2026-12-01", type: "email", sender: "Customer", internal: false, from: "a@b.it", to: "help", subject: "VPN", content_type: "text/html", body: "<p>Ciao,<br>&Egrave; la VPN: &egrave; gi&ugrave;&nbsp;&amp; non va &euro;&#8217;</p>", attachments: [{ id: 5, filename: "log.txt", size: "11", preferences: { "Content-Type": "text/plain" } }] },
          { id: 2, created_at: "2026-12-02", type: "note", sender: "Agent", internal: true, content_type: "text/plain", body: "nota interna", attachments: [] },
        ]);
      if (z === "/ticket_attachment/7/1/5") {
        res.writeHead(200, { "Content-Type": "text/plain", "Content-Disposition": 'attachment; filename="log.txt"' });
        return res.end("errore 42\n");
      }
      return json(res, 404, { error: `zammad ${z}` });
    }

    // ---- BookStack
    if (p.startsWith("/bs/")) {
      if (req.headers.authorization !== "Token BID:BSEC") return json(res, 401, { message: "auth" });
      const b = p.slice("/bs/api".length);
      if (req.method === "POST" && b === "/pages") return json(res, 200, { id: 10, name: JSON.parse(body).name, slug: "nuova", book_slug: "it" });
      if (req.method === "PUT" && b === "/pages/3") return json(res, 200, { id: 3, name: JSON.parse(body).name ?? "Backup", slug: "backup", book_slug: "it", revision_count: 2 });
      if (req.method === "POST" && b === "/chapters") { const x = JSON.parse(body); return json(res, 200, { id: 11, name: x.name, book_id: x.book_id }); }
      if (b === "/search") return json(res, 200, { total: 1, data: [{ type: "page", id: 3, name: "Backup", url: "http://x/books/it/page/backup", book_id: 1, chapter_id: 0, tags: [{ name: "proc", value: "" }], preview_html: { content: "Il <strong>backup</strong> notturno" } }] });
      if (b === "/books" && u.searchParams.get("filter[slug]") === "it") return json(res, 200, { total: 1, data: [{ id: 1, slug: "it" }] });
      if (b === "/books") return json(res, 200, { total: 1, data: [{ id: 1, name: "IT", slug: "it", description: "doc", updated_at: "2026-12-01" }] });
      if (b === "/pages" && u.searchParams.get("filter[slug]") === "backup" && u.searchParams.get("filter[book_id]") === "1") return json(res, 200, { total: 1, data: [{ id: 3 }] });
      if (b === "/pages/3") return json(res, 200, { id: 3, name: "Backup", slug: "backup", book_slug: "it", book_id: 1, chapter_id: 2, markdown: "", updated_at: "2026-12-01", updated_by: { name: "Fab" }, tags: [{ name: "proc", value: "" }] });
      if (b === "/pages/3/export/markdown") {
        res.writeHead(200, { "Content-Type": "text/markdown" });
        return res.end("# Backup\n\nrestic ogni notte");
      }
      if (b === "/books/1") return json(res, 200, { id: 1, name: "IT", slug: "it", tags: [], contents: [{ type: "chapter", id: 2, name: "Server", url: "u", pages: [{ type: "page", id: 3, name: "Backup", url: "u3" }] }, { type: "page", id: 4, name: "Intro", url: "u4" }] });
      if (b === "/chapters/2") return json(res, 200, { id: 2, name: "Server", book_id: 1, tags: [], pages: [{ id: 3, name: "Backup", slug: "backup" }] });
      return json(res, 404, { message: `bookstack ${b}` });
    }

    // ---- Wiki.js
    if (p === "/wiki/graphql") {
      if (req.headers.authorization !== "Bearer WTOK") return json(res, 401, { errors: [{ message: "auth" }] });
      const { query, variables } = JSON.parse(body);
      const page = { id: 9, path: "procedure/backup", locale: "it", title: "Backup", description: "d", content: "## Backup\nrestic", contentType: "markdown", editor: "markdown", isPublished: true, isPrivate: false, createdAt: "c", updatedAt: "u", authorName: "Fab", creatorName: "Fab", tags: [{ tag: "proc", title: "proc" }] };
      const ok = { succeeded: true, errorCode: 0, slug: "success", message: "ok" };
      if (/^\s*mutation/.test(query) && query.includes("create(")) return json(res, 200, { data: { pages: { create: { responseResult: ok, page: { id: 12, path: variables.path, locale: variables.locale } } } } });
      if (/^\s*mutation/.test(query) && query.includes("update(")) { lastWikiUpdate = variables; return json(res, 200, { data: { pages: { update: { responseResult: ok } } } }); }
      if (query.includes("search(")) return json(res, 200, { data: { pages: { search: { totalHits: 1, suggestions: [], results: [{ id: "9", title: "Backup", description: "d", path: "procedure/backup", locale: "it" }] } } } });
      if (query.includes("singleByPath(")) {
        const ok = variables.p === "procedure/backup" && variables.l === "it";
        return json(res, 200, { data: { pages: { singleByPath: ok ? page : null } } });
      }
      if (query.includes("single(")) return json(res, 200, { data: { pages: { single: variables.id === 9 ? page : null } } });
      if (query.includes("list(")) return json(res, 200, { data: { pages: { list: [{ id: 9, path: "procedure/backup", locale: "it", title: "Backup", description: "d", isPublished: true, updatedAt: "u", tags: ["proc"] }] } } });
      return json(res, 400, { errors: [{ message: "unknown query" }] });
    }
    json(res, 404, {});
  });
});

function startServer(plugin, env) {
  const child = spawn(process.execPath, [`${root}plugins/${plugin}/server/server.js`], { env: { PATH: process.env.PATH, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  const pending = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  let n = 0;
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++n;
      const t = setTimeout(() => reject(new Error(`timeout ${method}`)), 10000);
      pending.set(id, (m) => (clearTimeout(t), resolve(m)));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const call = async (name, args) => {
    currentTool = name;
    const m = await rpc("tools/call", { name, arguments: args });
    const text = m.result.content[0].text;
    if (m.result.isError) return { error: text };
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  return { child, rpc, call, notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n") };
}

let failures = 0;
async function check(label, fn) {
  try {
    await fn();
    console.log(`  ok   ${label}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${label}\n       ${e.message}`);
  }
}

await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${mock.address().port}`;

// ------------------------------------------------------------------ Zammad
console.log("rf-zammad");
{
  const s = startServer("rf-zammad", { ZAMMAD_URL: `${base}/zammad/`, ZAMMAD_TOKEN: "ZTOK" });
  await check("initialize + tools/list", async () => {
    const init = await s.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.equal(init.result.serverInfo.name, "rf-zammad");
    s.notify("notifications/initialized");
    const tools = (await s.rpc("tools/list", {})).result.tools;
    assert.deepEqual(tools.map((t) => t.name).sort(), ["zammad_add_article", "zammad_create_ticket", "zammad_get_attachment", "zammad_get_options", "zammad_get_ticket", "zammad_get_ticket_articles", "zammad_search_tickets", "zammad_update_ticket"]);
    const ann = (n) => tools.find((t) => t.name === n).annotations;
    assert.equal(ann("zammad_search_tickets").readOnlyHint, true);
    assert.deepEqual([ann("zammad_create_ticket").readOnlyHint, ann("zammad_create_ticket").destructiveHint], [false, false]);
    assert.deepEqual([ann("zammad_update_ticket").readOnlyHint, ann("zammad_update_ticket").destructiveHint], [false, true]);
  });
  await check("search", async () => {
    const r = await s.call("zammad_search_tickets", { query: "vpn" });
    assert.equal(r.count, 1);
    assert.equal(r.tickets[0].url, `${base}/zammad/#ticket/zoom/7`);
  });
  await check("get ticket by number, id, url", async () => {
    for (const a of [{ number: "#25001" }, { id: 7 }, { url: "https://h/#ticket/zoom/7" }]) {
      const t = await s.call("zammad_get_ticket", a);
      assert.equal(t.id, 7, JSON.stringify(a));
      assert.deepEqual(t.tags, ["vpn"]);
    }
  });
  await check("unknown number gives a clear error", async () => {
    const r = await s.call("zammad_get_ticket", { number: "99999" });
    assert.match(r.error, /Nessun ticket con numero 99999/);
  });
  await check("articles: html -> text, internal filter", async () => {
    const r = await s.call("zammad_get_ticket_articles", { id: 7 });
    assert.equal(r.articles[0].body, "Ciao,\nÈ la VPN: è giù & non va €’");
    assert.equal(r.articles[0].attachments[0].filename, "log.txt");
    const pub = await s.call("zammad_get_ticket_articles", { id: 7, include_internal: false });
    assert.equal(pub.articles.length, 1);
  });
  await check("attachment saved to file", async () => {
    const r = await s.call("zammad_get_attachment", { ticket_id: 7, article_id: 1, attachment_id: 5 });
    assert.ok(existsSync(r.path));
    assert.equal(readFileSync(r.path, "utf8"), "errore 42\n");
    assert.equal(r.text, "errore 42\n");
  });
  await check("options", async () => {
    const r = await s.call("zammad_get_options", {});
    assert.deepEqual(r.groups, ["Users"]);
    assert.deepEqual(r.states, ["open", "closed"]);
  });
  await check("write: create ticket", async () => {
    const r = await s.call("zammad_create_ticket", { title: "Nuovo", group: "Users", customer: "a@b.it", body: "testo" });
    assert.equal(r.number, "25002");
    const b = JSON.parse(seen.findLast((x) => x.method === "POST" && x.path.endsWith("/tickets")).body);
    assert.equal(b.customer_id, "guess:a@b.it");
    assert.deepEqual([b.article.type, b.article.internal], ["note", false]);
  });
  await check("write: note internal by default, email needs 'to'", async () => {
    assert.equal((await s.call("zammad_add_article", { number: "25001", body: "nota" })).internal, true);
    assert.match((await s.call("zammad_add_article", { id: 7, body: "x", type: "email" })).error, /serve 'to'/);
    assert.equal((await s.call("zammad_add_article", { id: 7, body: "x", type: "email", to: "a@b.it" })).internal, false);
  });
  await check("write: update ticket and tags", async () => {
    const r = await s.call("zammad_update_ticket", { id: 7, state: "closed", add_tags: ["fatto"], remove_tags: ["vpn"] });
    assert.deepEqual(r.changed, { state: "closed" });
    assert.equal(r.state, "closed");
    assert.ok(seen.some((x) => x.method === "DELETE" && x.path.endsWith("/tags/remove")));
    assert.match((await s.call("zammad_update_ticket", { id: 7 })).error, /Nessuna modifica/);
  });
  s.child.kill();
}
await check("zammad: missing configuration is reported, not crashing", async () => {
  const s = startServer("rf-zammad", { ZAMMAD_URL: "${user_config.base_url}", ZAMMAD_TOKEN: "" });
  await s.rpc("initialize", {});
  const r = await s.call("zammad_search_tickets", { query: "x" });
  assert.match(r.error, /non impostato/);
  s.child.kill();
});
await check("zammad: wrong token -> HTTP 401 without leaking the token", async () => {
  const s = startServer("rf-zammad", { ZAMMAD_URL: `${base}/zammad`, ZAMMAD_TOKEN: "SBAGLIATO" });
  await s.rpc("initialize", {});
  const r = await s.call("zammad_search_tickets", { query: "x" });
  assert.match(r.error, /HTTP 401/);
  assert.doesNotMatch(r.error, /SBAGLIATO/);
  s.child.kill();
});

// ------------------------------------------------------------------ BookStack
console.log("rf-bookstack");
{
  const s = startServer("rf-bookstack", { BOOKSTACK_URL: `${base}/bs`, BOOKSTACK_TOKEN_ID: "BID", BOOKSTACK_TOKEN_SECRET: "BSEC" });
  await s.rpc("initialize", {});
  await check("tools/list", async () => {
    const names = (await s.rpc("tools/list", {})).result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["bookstack_create_chapter", "bookstack_create_page", "bookstack_get_book", "bookstack_get_chapter", "bookstack_get_page", "bookstack_list_books", "bookstack_search", "bookstack_update_page"]);
  });
  await check("search with text preview", async () => {
    const r = await s.call("bookstack_search", { query: "backup" });
    assert.equal(r.results[0].preview, "Il backup notturno");
    assert.deepEqual(r.results[0].tags, ["proc"]);
  });
  await check("get page by id (falls back to markdown export)", async () => {
    const r = await s.call("bookstack_get_page", { id: 3 });
    assert.match(r, /restic ogni notte/);
    assert.match(r, /url: .*\/bs\/books\/it\/page\/backup/);
  });
  await check("get page by URL (slug lookup)", async () => {
    const r = await s.call("bookstack_get_page", { url: "https://bs.zerbosrl.it/books/it/page/backup" });
    assert.match(r, /^# Backup/);
  });
  await check("list books, book contents, chapter", async () => {
    assert.equal((await s.call("bookstack_list_books", {})).books[0].name, "IT");
    const b = await s.call("bookstack_get_book", { url: "https://bs.zerbosrl.it/books/it" });
    assert.equal(b.contents[0].pages[0].name, "Backup");
    assert.equal((await s.call("bookstack_get_chapter", { id: 2 })).pages.length, 1);
  });
  await check("write: create page (book or chapter required), tags parsed", async () => {
    assert.match((await s.call("bookstack_create_page", { name: "N", markdown: "x" })).error, /book_id oppure chapter_id/);
    const r = await s.call("bookstack_create_page", { chapter_id: 2, name: "Nuova", markdown: "# ciao", tags: ["proc", "stato: bozza"] });
    assert.equal(r.id, 10);
    const b = JSON.parse(seen.findLast((x) => x.method === "POST" && x.path.endsWith("/pages")).body);
    assert.deepEqual(b.tags, [{ name: "proc", value: "" }, { name: "stato", value: "bozza" }]);
    assert.deepEqual([b.chapter_id, b.book_id], [2, undefined]);
  });
  await check("write: update page by URL sends only what changes; create chapter", async () => {
    const r = await s.call("bookstack_update_page", { url: "https://bs.zerbosrl.it/books/it/page/backup", markdown: "nuovo" });
    assert.equal(r.revision_count, 2);
    assert.deepEqual(JSON.parse(seen.findLast((x) => x.method === "PUT").body), { markdown: "nuovo" });
    assert.equal((await s.call("bookstack_create_chapter", { book_id: 1, name: "Rete" })).id, 11);
  });
  s.child.kill();
}

// ------------------------------------------------------------------ Wiki.js
console.log("rf-wikijs");
{
  const s = startServer("rf-wikijs", { WIKIJS_URL: `${base}/wiki`, WIKIJS_TOKEN: "WTOK", WIKIJS_LOCALE: "it" });
  await s.rpc("initialize", {});
  await check("tools/list", async () => {
    const names = (await s.rpc("tools/list", {})).result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["wikijs_create_page", "wikijs_get_page", "wikijs_list_pages", "wikijs_search", "wikijs_update_page"]);
  });
  await check("search", async () => {
    const r = await s.call("wikijs_search", { query: "backup" });
    assert.equal(r.results[0].id, 9);
    assert.equal(r.results[0].url, `${base}/wiki/it/procedure/backup`);
  });
  await check("get page by id, path, url (with and without locale)", async () => {
    for (const a of [{ id: 9 }, { path: "procedure/backup" }, { url: "https://wiki/it/procedure/backup" }, { url: "https://wiki/procedure/backup" }]) {
      const r = await s.call("wikijs_get_page", a);
      assert.match(String(r), /^# Backup/, JSON.stringify(a) + " -> " + JSON.stringify(r));
    }
  });
  await check("list pages", async () => {
    const r = await s.call("wikijs_list_pages", { tags: ["proc"] });
    assert.equal(r[0].path, "procedure/backup");
  });
  await check("write: create page", async () => {
    const r = await s.call("wikijs_create_page", { path: "/note/nuova/", title: "Nuova", content: "x" });
    assert.equal(r.url, `${base}/wiki/it/note/nuova`);
  });
  await check("write: update keeps fields not given (published, tags, title, path)", async () => {
    const r = await s.call("wikijs_update_page", { id: 9, content: "nuovo" });
    assert.deepEqual(r.changed, ["content"]);
    assert.equal(lastWikiUpdate.content, "nuovo");
    assert.equal(lastWikiUpdate.isPublished, true);
    assert.deepEqual(lastWikiUpdate.tags, ["proc"]);
    assert.equal(lastWikiUpdate.title, "Backup");
    assert.equal(lastWikiUpdate.path, "procedure/backup");
  });
  s.child.kill();
}

// ------------------------------------------------------------------ read only
console.log("lettura e scrittura");
const isWriteTool = (t) => /_(create|update|add)_/.test(t ?? "");
const isWriteReq = (r) => (r.path.endsWith("/graphql") ? /^\s*mutation\b/i.test(JSON.parse(r.body).query) : r.method !== "GET");
await check("read tools never write", async () => {
  const reads = seen.filter((r) => r.tool && !isWriteTool(r.tool));
  for (const r of reads) assert.ok(!isWriteReq(r), `${r.tool}: ${r.method} ${r.path}`);
  console.log(`       ${reads.length} richieste di strumenti di lettura controllate`);
});
await check("every write request comes from a write tool", async () => {
  const writes = seen.filter(isWriteReq);
  for (const r of writes) assert.ok(isWriteTool(r.tool), `${r.method} ${r.path} da ${r.tool}`);
  console.log(`       ${writes.length} scritture, tutte da strumenti di scrittura`);
});

mock.close();
console.log(failures ? `\n${failures} test FALLITI` : "\ntutti i test passati");
process.exit(failures ? 1 : 0);
