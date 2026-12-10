#!/usr/bin/env node
// MCP server for BookStack: read tools (GET) and write tools (create/update
// pages, create chapters; no deletes). Writes are gated outside this server:
// Claude Code "ask" permission rules and the plugin skill require confirmation.
//
// Environment:
//   BOOKSTACK_URL           e.g. https://bs.zerbosrl.it
//   BOOKSTACK_TOKEN_ID      API token id     (My Account > Access & Security > API Tokens)
//   BOOKSTACK_TOKEN_SECRET  API token secret

import { serve, baseUrl, secret, httpJson, httpRaw, htmlToText, clampInt } from "./mcp.js";

const auth = () => ({ Authorization: `Token ${secret("BOOKSTACK_TOKEN_ID")}:${secret("BOOKSTACK_TOKEN_SECRET")}` });
const api = (path) => `${baseUrl("BOOKSTACK_URL")}/api${path}`;
const get = (path) => httpJson(api(path), { headers: auth() });
const send = (method, path, body) => httpJson(api(path), { method, headers: auth(), body });
const tagsIn = (tags) =>
  (tags ?? []).map((t) => {
    if (typeof t !== "string") return t;
    const i = t.indexOf(":");
    return i < 0 ? { name: t.trim(), value: "" } : { name: t.slice(0, i).trim(), value: t.slice(i + 1).trim() };
  });
const qs = (o) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]));

const tagList = (tags) => (tags ?? []).map((t) => (t.value ? `${t.name}: ${t.value}` : t.name));
const pageUrl = (p) => (p.book_slug && p.slug ? `${baseUrl("BOOKSTACK_URL")}/books/${p.book_slug}/page/${p.slug}` : undefined);

async function idBySlug(kind, slug, extra = {}) {
  const res = await get(`/${kind}?${qs({ "filter[slug]": slug, count: 1, ...extra })}`);
  if (!res.data?.length) throw new Error(`Nessun elemento ${kind} con slug "${slug}"`);
  return res.data[0].id;
}

// Accepts a page id or a page URL: .../books/<book-slug>/page/<page-slug>
async function resolvePageId({ id, url }) {
  if (id !== undefined && id !== null && id !== "") return Number(id);
  if (!url) throw new Error("Indica id oppure url della pagina");
  const m = new URL(url, baseUrl("BOOKSTACK_URL")).pathname.match(/\/books\/([^/]+)\/page\/([^/]+)/);
  if (!m) throw new Error(`URL di pagina non riconosciuto (atteso /books/<libro>/page/<pagina>): ${url}`);
  const bookId = await idBySlug("books", decodeURIComponent(m[1]));
  return idBySlug("pages", decodeURIComponent(m[2]), { "filter[book_id]": bookId });
}

async function resolveBookId({ id, url }) {
  if (id !== undefined && id !== null && id !== "") return Number(id);
  if (!url) throw new Error("Indica id oppure url del libro");
  const m = new URL(url, baseUrl("BOOKSTACK_URL")).pathname.match(/\/books\/([^/]+)/);
  if (!m) throw new Error(`URL di libro non riconosciuto (atteso /books/<libro>): ${url}`);
  return idBySlug("books", decodeURIComponent(m[1]));
}

const ref = (what) => ({
  id: { type: "integer", description: `${what} id` },
  url: { type: "string", description: `${what} URL on the BookStack site` },
});

const tools = [
  {
    name: "bookstack_search",
    description:
      "Search BookStack (shelves, books, chapters, pages). Supports BookStack search syntax: plain words, " +
      '"exact phrase", [tag] or [tag=value], {type:page}, {in_name:text}, {updated_by:me}, {created_after:2026-01-01}.',
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        count: { type: "integer", description: "Results per page (1-100, default 20)" },
        page: { type: "integer", description: "Result page, from 1" },
      },
      required: ["query"],
    },
    handler: async ({ query, count, page }) => {
      const res = await get(`/search?${qs({ query, count: clampInt(count, 20, 1, 100), page: clampInt(page, 1, 1, 1000) })}`);
      return {
        total: res.total,
        results: (res.data ?? []).map((r) => ({
          type: r.type,
          id: r.id,
          name: r.name,
          url: r.url,
          book_id: r.book_id,
          chapter_id: r.chapter_id,
          tags: tagList(r.tags),
          preview: htmlToText(r.preview_html?.content).slice(0, 400),
        })),
      };
    },
  },
  {
    name: "bookstack_get_page",
    description: "Read a BookStack page as Markdown, with its book, chapter, tags and dates. Give the page id or its URL.",
    inputSchema: { type: "object", properties: ref("Page") },
    handler: async (args) => {
      const pid = await resolvePageId(args);
      const p = await get(`/pages/${pid}`);
      let markdown = p.markdown;
      if (!markdown) {
        const res = await httpRaw(api(`/pages/${pid}/export/markdown`), { headers: auth() });
        markdown = await res.text();
      }
      return [
        `# ${p.name}`,
        "",
        `id: ${p.id} | book_id: ${p.book_id} | chapter_id: ${p.chapter_id || "-"} | updated: ${p.updated_at}` +
          (p.updated_by?.name ? ` da ${p.updated_by.name}` : ""),
        pageUrl(p) ? `url: ${pageUrl(p)}` : null,
        p.tags?.length ? `tags: ${tagList(p.tags).join(", ")}` : null,
        "",
        "---",
        "",
        markdown,
      ]
        .filter((l) => l !== null)
        .join("\n");
    },
  },
  {
    name: "bookstack_list_books",
    description: "List BookStack books (id, name, description, URL), sorted by name.",
    inputSchema: {
      type: "object",
      properties: {
        count: { type: "integer", description: "1-500, default 100" },
        offset: { type: "integer", description: "Skip this many books" },
      },
    },
    handler: async ({ count, offset }) => {
      const res = await get(`/books?${qs({ count: clampInt(count, 100, 1, 500), offset: clampInt(offset, 0, 0, 100000), sort: "+name" })}`);
      return {
        total: res.total,
        books: (res.data ?? []).map((b) => ({
          id: b.id,
          name: b.name,
          slug: b.slug,
          description: b.description,
          updated_at: b.updated_at,
          url: `${baseUrl("BOOKSTACK_URL")}/books/${b.slug}`,
        })),
      };
    },
  },
  {
    name: "bookstack_get_book",
    description: "Get a BookStack book's table of contents: its chapters with their pages, and the pages outside chapters. Give id or URL.",
    inputSchema: { type: "object", properties: ref("Book") },
    handler: async (args) => {
      const bid = await resolveBookId(args);
      const b = await get(`/books/${bid}`);
      const item = (x) => ({ type: x.type, id: x.id, name: x.name, url: x.url });
      return {
        id: b.id,
        name: b.name,
        description: b.description,
        tags: tagList(b.tags),
        url: `${baseUrl("BOOKSTACK_URL")}/books/${b.slug}`,
        contents: (b.contents ?? []).map((c) => (c.type === "chapter" ? { ...item(c), pages: (c.pages ?? []).map(item) } : item(c))),
      };
    },
  },
  {
    name: "bookstack_get_chapter",
    description: "Get a BookStack chapter with the list of its pages.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    handler: async ({ id }) => {
      const c = await get(`/chapters/${Number(id)}`);
      return {
        id: c.id,
        name: c.name,
        book_id: c.book_id,
        description: c.description,
        tags: tagList(c.tags),
        pages: (c.pages ?? []).map((p) => ({ id: p.id, name: p.name, slug: p.slug, updated_at: p.updated_at })),
      };
    },
  },

  // ------------------------------------------------------------------ writes
  {
    name: "bookstack_create_page",
    write: "create",
    description:
      "WRITE: create a BookStack page from Markdown, in a book or in a chapter. Only after the user explicitly " +
      "confirmed the location, title and full content.",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "integer", description: "Book id (give this or chapter_id)" },
        chapter_id: { type: "integer", description: "Chapter id (give this or book_id)" },
        name: { type: "string", description: "Page title" },
        markdown: { type: "string" },
        tags: { type: "array", items: { type: "string" }, description: 'Tags as "name" or "name: value"' },
      },
      required: ["name", "markdown"],
    },
    handler: async ({ book_id, chapter_id, name, markdown, tags }) => {
      if (!book_id && !chapter_id) throw new Error("Indica book_id oppure chapter_id");
      const p = await send("POST", "/pages", {
        ...(chapter_id ? { chapter_id } : { book_id }),
        name,
        markdown,
        ...(tags ? { tags: tagsIn(tags) } : {}),
      });
      return { created: true, id: p.id, name: p.name, url: pageUrl(p) };
    },
  },
  {
    name: "bookstack_update_page",
    write: "update",
    description:
      "WRITE: update a BookStack page: new title and/or new full Markdown content (replaces the whole page; BookStack " +
      "keeps the old revision) and/or new tags (replace all tags). Only after the user explicitly confirmed the changes.",
    inputSchema: {
      type: "object",
      properties: {
        ...ref("Page"),
        name: { type: "string" },
        markdown: { type: "string", description: "Full new content, not a fragment" },
        tags: { type: "array", items: { type: "string" }, description: "Replaces all tags" },
      },
    },
    handler: async ({ name, markdown, tags, ...r }) => {
      const pid = await resolvePageId(r);
      const body = {
        ...(name ? { name } : {}),
        ...(markdown !== undefined ? { markdown } : {}),
        ...(tags ? { tags: tagsIn(tags) } : {}),
      };
      if (!Object.keys(body).length) throw new Error("Nessuna modifica indicata");
      const p = await send("PUT", `/pages/${pid}`, body);
      return { updated: true, id: p.id, name: p.name, revision_count: p.revision_count, url: pageUrl(p) };
    },
  },
  {
    name: "bookstack_create_chapter",
    write: "create",
    description: "WRITE: create a chapter in a BookStack book. Only after the user explicitly confirmed book and name.",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "integer" },
        name: { type: "string" },
        description: { type: "string" },
      },
      required: ["book_id", "name"],
    },
    handler: async ({ book_id, name, description }) => {
      const c = await send("POST", "/chapters", { book_id, name, ...(description ? { description } : {}) });
      return { created: true, id: c.id, name: c.name, book_id: c.book_id };
    },
  },
];

serve({
  name: "rf-bookstack",
  version: "0.2.0",
  instructions:
    "BookStack knowledge base. Read freely (bookstack_search, bookstack_get_page). Tools marked WRITE change data: " +
    "call one only after showing the user exactly what will be written and getting an explicit yes.",
  tools,
});
