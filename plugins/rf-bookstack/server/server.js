#!/usr/bin/env node
// MCP server for BookStack, READ ONLY: only GET requests to the REST API.
//
// Environment:
//   BOOKSTACK_URL           e.g. https://bs.zerbosrl.it
//   BOOKSTACK_TOKEN_ID      API token id     (My Account > Access & Security > API Tokens)
//   BOOKSTACK_TOKEN_SECRET  API token secret

import { serve, baseUrl, secret, httpJson, httpRaw, htmlToText, clampInt } from "./mcp.js";

const auth = () => ({ Authorization: `Token ${secret("BOOKSTACK_TOKEN_ID")}:${secret("BOOKSTACK_TOKEN_SECRET")}` });
const api = (path) => `${baseUrl("BOOKSTACK_URL")}/api${path}`;
const get = (path) => httpJson(api(path), { headers: auth() });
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
];

serve({
  name: "rf-bookstack",
  version: "0.1.0",
  instructions: "Read-only access to the BookStack knowledge base. Search with bookstack_search, read pages with bookstack_get_page.",
  tools,
});
