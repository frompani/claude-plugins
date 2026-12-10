#!/usr/bin/env node
// MCP server for Wiki.js 2.x, READ ONLY: only GraphQL queries, never mutations.
//
// Environment:
//   WIKIJS_URL     e.g. https://wiki.example.it
//   WIKIJS_TOKEN   API key (Administration > API Access), with read permissions
//   WIKIJS_LOCALE  default locale of the pages (default "en")

import { serve, baseUrl, secret, httpJson, clampInt } from "./mcp.js";

const defaultLocale = () => (process.env.WIKIJS_LOCALE ?? "").trim().replace(/^\$\{.*\}$/, "") || "en";

async function gql(query, variables = {}) {
  // Guard: this server must never send a mutation.
  if (/^\s*mutation\b/i.test(query)) throw new Error("Solo lettura: mutation non permesse");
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
];

serve({
  name: "rf-wikijs",
  version: "0.1.0",
  instructions: "Read-only access to the Wiki.js knowledge base. Search with wikijs_search, read pages with wikijs_get_page.",
  tools,
});
