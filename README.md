# claude-plugins (rf)

Plugin personali per Claude Code, **in sola lettura**:

| Plugin | Servizio | Strumenti |
|---|---|---|
| `rf-zammad` | Zammad (default `https://assistenza.zerbosrl.it`) | cerca ticket, dettagli, conversazione, allegati |
| `rf-bookstack` | BookStack (default `https://bs.zerbosrl.it`) | cerca, libri, capitoli, pagine in Markdown |
| `rf-wikijs` | Wiki.js 2.x | cerca, elenca, leggi pagine |

Ogni plugin ha un server MCP in Node senza dipendenze (`server/server.js`,
Node >= 18) e una skill che spiega a Claude come usarlo. Nessuno strumento
crea o modifica dati: solo richieste GET, e su Wiki.js solo query GraphQL
(le mutation sono bloccate nel codice).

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
  legata a un gruppo con sola lettura.

## Sviluppo

- Il codice MCP comune è in `shared/mcp.js`; ogni plugin ne ha una copia in
  `server/mcp.js`. Dopo una modifica: `node scripts/sync-shared.mjs`.
- Test offline (finto server HTTP locale, controlla anche la sola lettura):
  `node test/mock-test.mjs`
- Validazione: `claude plugin validate .` e `claude plugin validate plugins/<nome>`
