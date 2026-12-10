// Copies shared/mcp.js into every plugin's server/ folder.
// Run after editing shared/mcp.js:  node scripts/sync-shared.mjs
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
for (const p of readdirSync(join(root, "plugins"))) {
  copyFileSync(join(root, "shared/mcp.js"), join(root, "plugins", p, "server/mcp.js"));
  console.log(`aggiornato plugins/${p}/server/mcp.js`);
}
