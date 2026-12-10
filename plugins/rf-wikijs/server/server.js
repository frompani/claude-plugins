#!/usr/bin/env node
// MCP server for Wiki.js 2.x: read tools (GraphQL queries) and write tools
// (create/update pages; no deletes). Writes are gated outside this server:
// Claude Code "ask" permission rules and the plugin skill require confirmation.
//
// Environment:
//   WIKIJS_URL     e.g. https://wiki.example.it
//   WIKIJS_TOKEN   API key (Administration > API Access), with read permissions
//   WIKIJS_LOCALE  default locale of the pages (default "en")

import { serve, baseUrl, secret, httpJson, clampInt } from "./mcp.js";

const defaultLocale = () => (process.env.WIKIJS_LOCALE ?? "").trim().replace(/^\$\{.*\}$/, "") || "en";

async function gql(query, variables = {}, { mutation = false } = {}) {
  // Read tools never send mutations; only write tools pass { mutation: true }.
  if (!mutation && /^\s*mutation\b/i.test(query)) throw new Error("Mutation non permessa da uno strumento di lettura");
  const res = await httpJson(`${baseUrl("WIKIJS_URL")}/graphql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret("WIKIJS_TOKEN")}` },
    body: { query, variables },
  });
  if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
  return res.data;
}

const pageUrl = (locale, path) => `${baseUrl("WIKIJS_URL")}/${locale}/${path}`;

// Accepts a page URL: https://wiki/<locale>/<path> or https://wiki/<path>
function parsePageUrl(url) {
  let path = decodeURIComponent(new URL(url, baseUrl("WIKIJS_URL")).pathname).replace(/^\/+|\/+$/g, "");
  path = path.replace(/^(e|s|h|i)\//, ""); // editor, source, history, id views
  const seg = path.split("/");
  if (seg.length > 1 && /^[a-z]{2}(-[a-z]{2})?$/i.test(seg[0])) return { locale: seg[0], path: seg.slice(1).join("/") };
  return { locale: defaultLocale(), path };
}

const PAGE_FIELDS = `id path locale title description content contentType editor isPublished isPrivate
  createdAt updatedAt authorName creatorName tags { tag title }`;

const tools = [
  {
    name: "wikijs_search",
    description: "Full-text search of Wiki.js pages. Returns id, title, description, path, locale and URL of each match.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        locale: { type: "string", description: "Only pages in this locale" },
        path: { type: "string", description: "Only pages under this path" },
      },
      required: ["query"],
    },
    handler: async ({ query, locale, path }) => {
      const d = await gql(
        `query ($q: String!, $l: String, $p: String) {
           pages { search(query: $q, locale: $l, path: $p) { totalHits suggestions results { id title description path locale } } }
         }`,
        { q: query, l: locale || null, p: path || null },
      );
      const s = d.pages.search;
      return {
        total: s.totalHits,
        suggestions: s.suggestions,
        results: s.results.map((r) => ({ ...r, id: Number(r.id), url: pageUrl(r.locale, r.path) })),
      };
    },
  },
  {
    name: "wikijs_get_page",
    description: "Read a Wiki.js page (content in its source format, usually Markdown) with title, tags, author and dates. Give id, url, or path (+ locale).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        url: { type: "string", description: "Page URL on the wiki" },
        path: { type: "string", description: "Page path without locale, e.g. procedure/backup" },
        locale: { type: "string", description: "Locale for path (default: plugin setting)" },
      },
    },
    handler: async ({ id, url, path, locale }) => {
      let p;
      if (id !== undefined && id !== null && id !== "") {
        p = (await gql(`query ($id: Int!) { pages { single(id: $id) { ${PAGE_FIELDS} } } }`, { id: Number(id) })).pages.single;
      } else {
        const ref = url ? parsePageUrl(url) : path ? { path: path.replace(/^\/+|\/+$/g, ""), locale: locale || defaultLocale() } : null;
        if (!ref) throw new Error("Indica id, url oppure path della pagina");
        p = (
          await gql(`query ($p: String!, $l: String!) { pages { singleByPath(path: $p, locale: $l) { ${PAGE_FIELDS} } } }`, {
            p: ref.path,
            l: ref.locale,
          })
        ).pages.singleByPath;
      }
      if (!p) throw new Error("Pagina non trovata");
      return [
        `# ${p.title}`,
        "",
        `id: ${p.id} | ${p.locale}/${p.path} | editor: ${p.editor} | aggiornata: ${p.updatedAt} da ${p.authorName}` +
          (p.isPublished ? "" : " | NON pubblicata"),
        `url: ${pageUrl(p.locale, p.path)}`,
        p.description ? `descrizione: ${p.description}` : null,
        p.tags?.length ? `tags: ${p.tags.map((t) => t.tag).join(", ")}` : null,
        "",
        "---",
        "",
        p.content,
      ]
        .filter((l) => l !== null)
        .join("\n");
    },
  },
  {
    name: "wikijs_list_pages",
    description: "List Wiki.js pages (id, path, title, description, tags, dates), optionally filtered by tags or locale.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "1-1000, default 100" },
        order_by: { type: "string", enum: ["UPDATED", "TITLE", "PATH", "CREATED", "ID"], description: "Default UPDATED" },
        tags: { type: "array", items: { type: "string" }, description: "Only pages having all these tags" },
        locale: { type: "string" },
      },
    },
    handler: async ({ limit, order_by, tags, locale }) => {
      const d = await gql(
        `query ($n: Int, $o: PageOrderBy, $dir: PageOrderByDirection, $t: [String!], $l: String) {
           pages { list(limit: $n, orderBy: $o, orderByDirection: $dir, tags: $t, locale: $l) {
             id path locale title description isPublished updatedAt tags } }
         }`,
        {
          n: clampInt(limit, 100, 1, 1000),
          o: order_by || "UPDATED",
          dir: (order_by || "UPDATED") === "UPDATED" ? "DESC" : "ASC",
          t: tags?.length ? tags : null,
          l: locale || null,
        },
      );
      return d.pages.list.map((p) => ({ ...p, url: pageUrl(p.locale, p.path) }));
    },
  },

  // ------------------------------------------------------------------ writes
  {
    name: "wikijs_create_page",
    write: "create",
    description:
      "WRITE: create a Wiki.js page (Markdown editor). Only after the user explicitly confirmed path, title, " +
      "tags and the full content.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path without locale, e.g. procedure/backup" },
        title: { type: "string" },
        content: { type: "string", description: "Markdown" },
        description: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        locale: { type: "string", description: "Default: plugin setting" },
        is_published: { type: "boolean", description: "Default true" },
      },
      required: ["path", "title", "content"],
    },
    handler: async ({ path, title, content, description = "", tags = [], locale, is_published = true }) => {
      const l = locale || defaultLocale();
      const clean = path.replace(/^\/+|\/+$/g, "");
      const d = await gql(
        `mutation ($content: String!, $description: String!, $locale: String!, $path: String!, $tags: [String]!, $title: String!, $pub: Boolean!) {
           pages { create(content: $content, description: $description, editor: "markdown", isPublished: $pub, isPrivate: false,
                          locale: $locale, path: $path, tags: $tags, title: $title) {
             responseResult { succeeded errorCode slug message } page { id path locale } } }
         }`,
        { content, description, locale: l, path: clean, tags, title, pub: is_published },
        { mutation: true },
      );
      const r = d.pages.create;
      if (!r.responseResult.succeeded) throw new Error(`Wiki.js: ${r.responseResult.message} (${r.responseResult.slug})`);
      return { created: true, id: r.page?.id, url: pageUrl(l, clean) };
    },
  },
  {
    name: "wikijs_update_page",
    write: "update",
    description:
      "WRITE: update a Wiki.js page by id: new full content and/or title, description, tags, published flag. " +
      "Fields not given keep their current value (the page is re-read first). Wiki.js keeps the old version in history. " +
      "Only after the user explicitly confirmed the changes.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        content: { type: "string", description: "Full new content, not a fragment" },
        title: { type: "string" },
        description: { type: "string" },
        tags: { type: "array", items: { type: "string" }, description: "Replaces all tags" },
        is_published: { type: "boolean" },
      },
      required: ["id"],
    },
    handler: async ({ id, content, title, description, tags, is_published }) => {
      const given = { content, title, description, tags, is_published };
      const changed = Object.keys(given).filter((k) => given[k] !== undefined);
      if (!changed.length) throw new Error("Nessuna modifica indicata");
      const cur = (
        await gql(
          `query ($id: Int!) { pages { single(id: $id) {
             id path locale title description content editor isPublished isPrivate publishStartDate publishEndDate
             scriptCss scriptJs tags { tag } } } }`,
          { id: Number(id) },
        )
      ).pages.single;
      if (!cur) throw new Error(`Pagina ${id} non trovata`);
      const vars = {
        id: cur.id,
        content: content ?? cur.content,
        title: title ?? cur.title,
        description: description ?? cur.description ?? "",
        tags: tags ?? cur.tags.map((t) => t.tag),
        isPublished: is_published ?? cur.isPublished,
        isPrivate: cur.isPrivate,
        editor: cur.editor,
        locale: cur.locale,
        path: cur.path,
        scriptCss: cur.scriptCss ?? "",
        scriptJs: cur.scriptJs ?? "",
      };
      const dates = {};
      if (cur.publishStartDate) dates.publishStartDate = cur.publishStartDate;
      if (cur.publishEndDate) dates.publishEndDate = cur.publishEndDate;
      const decl = Object.keys(dates).map((k) => `, $${k}: Date`).join("");
      const args = Object.keys(dates).map((k) => `, ${k}: $${k}`).join("");
      const d = await gql(
        `mutation ($id: Int!, $content: String, $title: String, $description: String, $tags: [String], $isPublished: Boolean,
                   $isPrivate: Boolean, $editor: String, $locale: String, $path: String, $scriptCss: String, $scriptJs: String${decl}) {
           pages { update(id: $id, content: $content, title: $title, description: $description, tags: $tags,
                          isPublished: $isPublished, isPrivate: $isPrivate, editor: $editor, locale: $locale, path: $path,
                          scriptCss: $scriptCss, scriptJs: $scriptJs${args}) {
             responseResult { succeeded errorCode slug message } } }
         }`,
        { ...vars, ...dates },
        { mutation: true },
      );
      const r = d.pages.update.responseResult;
      if (!r.succeeded) throw new Error(`Wiki.js: ${r.message} (${r.slug})`);
      return { updated: true, id: cur.id, changed, url: pageUrl(cur.locale, cur.path) };
    },
  },
];

serve({
  name: "rf-wikijs",
  version: "0.2.0",
  instructions:
    "Wiki.js knowledge base. Read freely (wikijs_search, wikijs_get_page). Tools marked WRITE change data: " +
    "call one only after showing the user exactly what will be written and getting an explicit yes.",
  tools,
});
