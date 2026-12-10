# claude-plugins (rf)

Plugin personali per Claude Code. Lettura libera, **scrittura solo con conferma esplicita**:

| Plugin | Servizio | Lettura | Scrittura (con conferma) |
|---|---|---|---|
| `rf-zammad` | Zammad (default `https://assistenza.zerbosrl.it`) | cerca ticket, dettagli, conversazione, allegati, gruppi/stati/priorità | crea ticket, aggiungi nota o email, modifica stato/priorità/assegnatario/tag |
| `rf-bookstack` | BookStack (default `https://bs.zerbosrl.it`) | cerca, libri, capitoli, pagine in Markdown | crea e modifica pagine, crea capitoli |
| `rf-wikijs` | Wiki.js 2.x | cerca, elenca, leggi pagine | crea e modifica pagine |

Nessuno strumento cancella dati. Ogni plugin ha un server MCP in Node senza
dipendenze (`server/server.js`, Node >= 18) e una skill che spiega a Claude
come usarlo.

## Come funziona la conferma

1. **Skill**: prima di ogni scrittura Claude mostra esattamente cosa scriverà
   e dove, e aspetta un sì esplicito. Un sì vale per una sola operazione.
2. **Permessi di Claude Code**: regole `ask` in `~/.claude/settings.json` per
   ogni strumento di scrittura, così Claude Code chiede conferma anche in
   modalità automatica (elenco in fondo).
3. **Annotazioni MCP**: gli strumenti di scrittura sono dichiarati
   `readOnlyHint: false` (e `destructiveHint: true` quelli che modificano).

## Installazione

```
/plugin marketplace add ~/work/rf/claude-plugins      # oppure: frompani/<repo> da GitHub
/plugin install rf-zammad@rf
/plugin install rf-bookstack@rf
/plugin install rf-wikijs@rf
```

All'installazione Claude Code chiede URL e token e salva i token nel
portachiavi di sistema, mai in un file. Per cambiarli: `/plugin configure rf-zammad`.
Non passare i token con `--config` sulla riga di comando: finirebbero nella history.

## Token da creare (con i permessi minimi)

- **Zammad**: Profilo → Token di accesso → permesso `ticket.agent`.
- **BookStack**: Il mio account → Accesso e sicurezza → Token API (Token ID + Secret).
  L'utente deve avere il permesso "Accedere alle API di sistema"; conviene un
  ruolo con sola visualizzazione.
- **Wiki.js**: Amministrazione → Accesso API → attiva l'API → Nuova chiave,
  legata a un gruppo con permessi di lettura e scrittura pagine.

Il token decide cosa è possibile davvero: per usare un plugin in sola lettura
basta un token/utente senza permessi di scrittura.

## Sviluppo

- Il codice MCP comune è in `shared/mcp.js`; ogni plugin ne ha una copia in
  `server/mcp.js`. Dopo una modifica: `node scripts/sync-shared.mjs`.
- Test offline (finto server HTTP locale; controlla che gli strumenti di
  lettura non scrivano mai):
  `node test/mock-test.mjs`
- Validazione: `claude plugin validate .` e `claude plugin validate plugins/<nome>`

## Regole `ask` per `~/.claude/settings.json`

```json
"permissions": {
  "ask": [
    "mcp__plugin_rf-zammad_zammad__zammad_create_ticket",
    "mcp__plugin_rf-zammad_zammad__zammad_add_article",
    "mcp__plugin_rf-zammad_zammad__zammad_update_ticket",
    "mcp__plugin_rf-bookstack_bookstack__bookstack_create_page",
    "mcp__plugin_rf-bookstack_bookstack__bookstack_update_page",
    "mcp__plugin_rf-bookstack_bookstack__bookstack_create_chapter",
    "mcp__plugin_rf-wikijs_wikijs__wikijs_create_page",
    "mcp__plugin_rf-wikijs_wikijs__wikijs_update_page"
  ]
}
```
