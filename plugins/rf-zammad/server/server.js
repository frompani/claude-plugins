#!/usr/bin/env node
// MCP server for Zammad: read tools (GET) and write tools (create ticket,
// add article, update ticket). Writes are gated outside this server: Claude Code
// "ask" permission rules and the plugin skill require the user's confirmation.
//
// Environment:
//   ZAMMAD_URL    e.g. https://assistenza.zerbosrl.it
//   ZAMMAD_TOKEN  personal access token (Profile > Token Access), permission ticket.agent

import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { serve, baseUrl, secret, httpJson, httpRaw, htmlToText, clampInt } from "./mcp.js";

const auth = () => ({ Authorization: `Token token=${secret("ZAMMAD_TOKEN")}` });
const api = (path) => `${baseUrl("ZAMMAD_URL")}/api/v1${path}`;
const get = (path) => httpJson(api(path), { headers: auth() });
const send = (method, path, body) => httpJson(api(path), { method, headers: auth(), body });
const ticketUrl = (id) => `${baseUrl("ZAMMAD_URL")}/#ticket/zoom/${id}`;

function compactTicket(t) {
  return {
    id: t.id,
    number: t.number,
    title: t.title,
    state: t.state ?? t.state_id,
    priority: t.priority ?? t.priority_id,
    group: t.group ?? t.group_id,
    owner: t.owner ?? t.owner_id,
    customer: t.customer ?? t.customer_id,
    organization: t.organization ?? t.organization_id ?? null,
    tags: t.tags,
    created_at: t.created_at,
    updated_at: t.updated_at,
    last_contact_at: t.last_contact_at,
    pending_time: t.pending_time ?? null,
    article_count: t.article_count,
    url: ticketUrl(t.id),
  };
}

// Accepts the internal id, the ticket number or a ticket URL.
async function resolveTicketId({ id, number, url }) {
  if (url) {
    const m = String(url).match(/ticket\/zoom\/(\d+)/);
    if (!m) throw new Error(`URL non riconosciuto (atteso .../#ticket/zoom/<id>): ${url}`);
    return Number(m[1]);
  }
  if (id !== undefined && id !== null && id !== "") return Number(id);
  if (number !== undefined && number !== null && number !== "") {
    const n = String(number).replace(/^#/, "").trim();
    const res = await get(`/tickets/search?query=${encodeURIComponent(`number:${n}`)}&limit=1&expand=true`);
    const list = Array.isArray(res) ? res : (res.tickets ?? []).map((tid) => res.assets?.Ticket?.[tid] ?? { id: tid });
    if (!list.length) throw new Error(`Nessun ticket con numero ${n}`);
    return list[0].id;
  }
  throw new Error("Indica id, number oppure url del ticket");
}

const ticketRef = {
  id: { type: "integer", description: "Internal ticket id (the number in .../#ticket/zoom/<id>)" },
  number: { type: "string", description: "Ticket number as shown to users, e.g. 25001" },
  url: { type: "string", description: "Ticket URL ending in /#ticket/zoom/<id>" },
};

const tools = [
  {
    name: "zammad_search_tickets",
    description:
      "Search Zammad tickets. Uses Zammad search syntax (Elasticsearch): free text, or fields such as " +
      "state.name:open, number:25001, title:fattura, customer.email:x@y.it, group.name:Support, tags:vpn, " +
      "created_at:>now-7d, combined with AND / OR. Returns compact tickets, most recently updated first.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        limit: { type: "integer", description: "Max results (1-100, default 20)" },
        page: { type: "integer", description: "Result page, from 1" },
      },
      required: ["query"],
    },
    handler: async ({ query, limit, page }) => {
      const q = new URLSearchParams({
        query,
        limit: String(clampInt(limit, 20, 1, 100)),
        page: String(clampInt(page, 1, 1, 1000)),
        expand: "true",
        sort_by: "updated_at",
        order_by: "desc",
      });
      const res = await get(`/tickets/search?${q}`);
      const list = Array.isArray(res) ? res : (res.tickets ?? []).map((tid) => res.assets?.Ticket?.[tid] ?? { id: tid });
      return { count: list.length, tickets: list.map(compactTicket) };
    },
  },
  {
    name: "zammad_get_ticket",
    description: "Get one Zammad ticket's details (state, priority, group, owner, customer, tags, dates, URL). Give id, number or url.",
    inputSchema: { type: "object", properties: ticketRef },
    handler: async (args) => {
      const tid = await resolveTicketId(args);
      const t = await get(`/tickets/${tid}?expand=true`);
      let tags = [];
      try {
        tags = (await get(`/tags?object=Ticket&o_id=${tid}`)).tags ?? [];
      } catch {
        // tags are optional
      }
      return compactTicket({ ...t, tags });
    },
  },
  {
    name: "zammad_get_ticket_articles",
    description:
      "Get the conversation of a Zammad ticket: every article (emails, notes, phone, web) with sender, recipients, " +
      "date, type, internal flag, body as plain text and the list of attachments (use zammad_get_attachment to download one).",
    inputSchema: {
      type: "object",
      properties: {
        ...ticketRef,
        include_internal: { type: "boolean", description: "Include internal notes (default true)" },
        html: { type: "boolean", description: "Return the original HTML body instead of plain text (default false)" },
      },
    },
    handler: async ({ include_internal = true, html = false, ...ref }) => {
      const tid = await resolveTicketId(ref);
      const arts = await get(`/ticket_articles/by_ticket/${tid}?expand=true`);
      return {
        ticket_id: tid,
        url: ticketUrl(tid),
        articles: arts
          .filter((a) => include_internal || !a.internal)
          .map((a) => ({
            id: a.id,
            created_at: a.created_at,
            type: a.type ?? a.type_id,
            sender: a.sender ?? a.sender_id,
            internal: a.internal,
            from: a.from,
            to: a.to,
            cc: a.cc,
            subject: a.subject,
            body: html || a.content_type !== "text/html" ? a.body : htmlToText(a.body),
            attachments: (a.attachments ?? []).map((x) => ({
              id: x.id,
              filename: x.filename,
              size: Number(x.size),
              content_type: x.preferences?.["Content-Type"] ?? x.preferences?.["Mime-Type"],
            })),
          })),
      };
    },
  },
  {
    name: "zammad_get_attachment",
    description:
      "Download one attachment of a Zammad ticket article to a local temporary file and return its path " +
      "(open it with the Read tool: images and PDFs are supported). Small text files are also returned inline.",
    inputSchema: {
      type: "object",
      properties: {
        ticket_id: { type: "integer" },
        article_id: { type: "integer" },
        attachment_id: { type: "integer" },
        filename: { type: "string", description: "Optional file name to save as" },
      },
      required: ["ticket_id", "article_id", "attachment_id"],
    },
    handler: async ({ ticket_id, article_id, attachment_id, filename }) => {
      const res = await httpRaw(api(`/ticket_attachment/${ticket_id}/${article_id}/${attachment_id}`), { headers: auth() });
      const buf = Buffer.from(await res.arrayBuffer());
      const type = res.headers.get("content-type") ?? "application/octet-stream";
      const cd = res.headers.get("content-disposition") ?? "";
      const fromHeader = decodeURIComponent((cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i) ?? [])[1] ?? "");
      const name = basename(filename || fromHeader || `attachment-${attachment_id}`).replace(/[^\w.\- ]/g, "_");
      const dir = join(tmpdir(), "rf-zammad", String(ticket_id));
      await mkdir(dir, { recursive: true });
      const path = join(dir, name);
      await writeFile(path, buf);
      const out = { path, content_type: type, size: buf.length };
      if (/^text\/|json|xml|csv/.test(type) && buf.length <= 100000) out.text = buf.toString("utf8");
      return out;
    },
  },
  {
    name: "zammad_get_options",
    description: "List Zammad groups, ticket states and priorities (names to use when creating or updating tickets).",
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const [groups, states, priorities] = await Promise.all([get("/groups"), get("/ticket_states"), get("/ticket_priorities")]);
      const active = (l) => l.filter((x) => x.active !== false).map((x) => x.name);
      return { groups: active(groups), states: active(states), priorities: active(priorities) };
    },
  },

  // ------------------------------------------------------------------ writes
  {
    name: "zammad_create_ticket",
    write: "create",
    description:
      "WRITE: create a new Zammad ticket with a first article. Only after the user explicitly confirmed the exact " +
      "title, group, customer and text. customer is the customer's e-mail (or login); an unknown e-mail creates the customer.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        group: { type: "string", description: "Group name, e.g. Users (see zammad_get_options)" },
        customer: { type: "string", description: "Customer e-mail or login" },
        body: { type: "string", description: "Text of the first article" },
        article_type: { type: "string", enum: ["note", "phone", "web"], description: "Default note (does not send any e-mail)" },
        internal: { type: "boolean", description: "First article internal (default false)" },
        state: { type: "string", description: "Initial state name, default new" },
        priority: { type: "string", description: "Priority name, e.g. 2 normal" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["title", "group", "customer", "body"],
    },
    handler: async ({ title, group, customer, body, article_type = "note", internal = false, state, priority, tags }) => {
      const t = await send("POST", "/tickets", {
        title,
        group,
        customer_id: `guess:${customer}`,
        ...(state ? { state } : {}),
        ...(priority ? { priority } : {}),
        ...(tags?.length ? { tags: tags.join(",") } : {}),
        article: { subject: title, body, type: article_type, internal, content_type: "text/plain" },
      });
      return { created: true, id: t.id, number: t.number, url: ticketUrl(t.id) };
    },
  },
  {
    name: "zammad_add_article",
    write: "create",
    description:
      "WRITE: add an article to a Zammad ticket. type note (default, internal by default) adds a note; type email SENDS " +
      "AN E-MAIL to the recipients in 'to'. Only after the user explicitly confirmed the exact text, type, internal flag and recipients.",
    inputSchema: {
      type: "object",
      properties: {
        ...ticketRef,
        body: { type: "string" },
        type: { type: "string", enum: ["note", "email", "phone"], description: "Default note" },
        internal: { type: "boolean", description: "Default true for note, false for email" },
        to: { type: "string", description: "Recipients, required for email" },
        cc: { type: "string" },
        subject: { type: "string" },
        html: { type: "boolean", description: "body is HTML (default plain text)" },
      },
      required: ["body"],
    },
    handler: async ({ body, type = "note", internal, to, cc, subject, html = false, ...ref }) => {
      if (type === "email" && !to) throw new Error("Per type email serve 'to'");
      const tid = await resolveTicketId(ref);
      const a = await send("POST", "/ticket_articles", {
        ticket_id: tid,
        body,
        type,
        internal: internal ?? type !== "email",
        content_type: html ? "text/html" : "text/plain",
        ...(to ? { to } : {}),
        ...(cc ? { cc } : {}),
        ...(subject ? { subject } : {}),
      });
      return { created: true, article_id: a.id, ticket_id: tid, type, internal: a.internal, url: ticketUrl(tid) };
    },
  },
  {
    name: "zammad_update_ticket",
    write: "update",
    description:
      "WRITE: change fields of a Zammad ticket (state, priority, group, owner, title, pending time) and add or remove tags. " +
      "Only after the user explicitly confirmed each change.",
    inputSchema: {
      type: "object",
      properties: {
        ...ticketRef,
        state: { type: "string", description: "State name, e.g. open, closed, pending reminder" },
        priority: { type: "string", description: "Priority name, e.g. 3 high" },
        group: { type: "string" },
        owner: { type: "string", description: "Owner login or e-mail" },
        title: { type: "string" },
        pending_time: { type: "string", description: "ISO date-time, needed by pending states" },
        add_tags: { type: "array", items: { type: "string" } },
        remove_tags: { type: "array", items: { type: "string" } },
      },
    },
    handler: async ({ state, priority, group, owner, title, pending_time, add_tags = [], remove_tags = [], ...ref }) => {
      const tid = await resolveTicketId(ref);
      const fields = Object.fromEntries(
        Object.entries({ state, priority, group, owner, title, pending_time }).filter(([, v]) => v !== undefined && v !== null && v !== ""),
      );
      if (!Object.keys(fields).length && !add_tags.length && !remove_tags.length) throw new Error("Nessuna modifica indicata");
      let t;
      if (Object.keys(fields).length) t = await send("PUT", `/tickets/${tid}`, fields);
      for (const item of add_tags) await send("POST", "/tags/add", { object: "Ticket", o_id: tid, item });
      for (const item of remove_tags) await send("DELETE", "/tags/remove", { object: "Ticket", o_id: tid, item });
      return { updated: true, ticket_id: tid, changed: fields, add_tags, remove_tags, state: t?.state ?? t?.state_id, url: ticketUrl(tid) };
    },
  },
];

serve({
  name: "rf-zammad",
  version: "0.2.0",
  instructions:
    "Zammad helpdesk. Read freely (zammad_search_tickets, zammad_get_ticket, zammad_get_ticket_articles). " +
    "Tools marked WRITE change data: call one only after showing the user exactly what will be written and getting an explicit yes.",
  tools,
});
