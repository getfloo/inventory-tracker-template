# Inventory tracker template for Floo

A shared inventory tracker for a warehouse, stockroom or office: your team signs in, records stock in and out, and sees what is running low.

![Inventory tracker running on Floo, with sample data](docs/screenshot.png)

## What you get

- **Sign-in for your team, with roles.** Floo runs the login. Admins add and edit items; members record stock movements. Nobody else gets in.
- **Stock that always adds up.** Every change is a movement (in, out or adjustment) with who, when and a note. Quantity on hand is updated in the same database transaction, so it always equals the sum of the movements and can never go below zero.
- **Low-stock view.** Search by SKU, name or location, filter to items at or below their reorder point, and open any item for its full movement history.
- **A built-in assistant.** Ask "what do I need to reorder?" or say "we used 2 rolls of tape". It answers from live stock with the signed-in person's permissions, and changes nothing until they confirm. Conversations are saved and private to each person.
- **Daily low-stock check.** A floo cron job records which items need reordering every morning, and the item list shows the latest check.
- **Agent API.** Your agents can list low-stock items, read an item with its recent movements and record movements, with your own floo key or an app API key, and a generated OpenAPI document.
- **Managed Postgres.** Migrations run once per deploy. Nothing to provision.

Try the [stock-sync replay](examples/stock-sync-replay). It loses an acknowledgement, restarts and rejects an older count. Run it locally with Node.

## Run the first request locally

Use Node.js 24 and PostgreSQL 17 with `initdb`, `pg_ctl` and `psql` on `PATH`. In a fresh clone on macOS or Linux, run as a regular user.

```sh
npm ci --ignore-scripts --no-audit --no-fund
scripts/test-postgres
```

The test declines a stock change, then sends two confirmations for a new proposal. It calls the assistant route with a simulated staff identity and model stream, checks the movement history in Postgres, reruns the migrations and runs the low-stock command locally.

Expect `PASS: 3 rolls left, 1 outbound movement, 1 low-stock item`.

The [test](tests/postgres.test.ts) uses a disposable Postgres database on a private Unix socket. It skips the hosted gateway and needs no keys. `floo dev` below uses your app's dev database instead.

## Deploy with your agent

Open the [template page](https://getfloo.com/templates/inventory-tracker) or [create your own repository](https://github.com/getfloo/inventory-tracker-template/generate). For [Claude Code](https://getfloo.com/docs/guides/agent-setup#allow-floo-commands), [Codex](https://getfloo.com/docs/deploy/codex) or another agent with terminal access, start in a clone of your copy.

```text
Read AGENTS.md and floo.app.toml. Keep the existing routes, access settings and migration command.
Run the local Postgres check in the README. Confirm the target org and app name with me.
Run floo deploy --preflight --json. Report any setup steps and wait for approval before deploying dev.
```

For a [Floo-hosted project](https://getfloo.com/docs/deploy/without-github), keep your project's app name when copying the template files. For your GitHub repository, commit and push any app name change before deploying. Use the [Floo CLI](https://getfloo.com/docs/introduction) from your own clone.

```sh
floo auth login
floo deploy --preflight --json
floo deploy
```

`floo deploy` connects your repository, creates the app and deploys it. If Floo has no access to the repository yet, it stops with a link to install the Floo GitHub App; finish that and run `floo deploy` again. Every push to your default branch deploys again. Then invite your team, and make at least one person an admin so they can add items:

```sh
floo apps invite teammate@example.com --role member
floo apps invite lead@example.com --role admin
```

To give an agent access to the API, mint a key with the `api` scope:

```sh
floo apps consumers create restock-agent
floo apps keys create restock-agent-key --consumer restock-agent --scope api
```

## Verify dev

Sign in as an admin and add five rolls of tape with a reorder point of three. Record two rolls out. Reload the item and check for three left and one outbound movement. To try the assistant, [model calls](https://getfloo.com/docs/guides/models) require Floo's Enterprise plan. On another plan, [use your own Anthropic key](#use-your-own-anthropic-key).

If dev still serves the previous revision, check `floo status --json` and open the [failed migration log](https://getfloo.com/docs/guides/deploy-migration-failed) for the failed deploy ID. Restore any edited migration from Git and add a new one. Check schema compatibility before a [code rollback](https://getfloo.com/docs/guides/rollbacks).

## Customize

Ask your agent to extend it. For example:

- "Add a suppliers table and a supplier on each item, and show the supplier's contact on the low-stock check."
- "Add a CSV export of the item list and of an item's movement history."
- "Let admins archive an item so it leaves the list but keeps its history."
- "Add a `transfer` that moves stock between two locations as one out and one in, in a single transaction."
- "Add a reorder quantity per item and a page that lists what to order from each low-stock check."

`AGENTS.md` tells the agent how this app is put together and which rules to keep.

## Local development

```sh
npm ci
floo dev --fixture-user you@example.com --fixture-role admin
# In another terminal in the same directory
floo run --service web -- npm run seed   # sample items, only into an empty database
npm test
```

`floo dev` runs the migrations and the app against your app's dev database and prints an auth-proxied URL that signs you in as the fixture user. `npm run seed` loads sample items and movements and is never run on deploy. `npm test` needs no database.

## How it works

| Route | Who | What |
|---|---|---|
| `/` | everyone signed in | Item list, search, low-stock filter, quick movement form, last low-stock check |
| `/items/[id]` | everyone signed in | Item details, movement form, latest 50 movements |
| `/items/new`, `/items/[id]/edit` | admins | Add an item (with an opening quantity), edit its details |
| `/api-docs` | everyone signed in | The API reference |
| `/api/*` | Members' Floo keys, and app API keys with the `api` scope | The agent API |

**Roles.** Floo sends each person's app role (`admin` or `member`) in a header that only its gateway can set. The server checks it on every admin page and action.

**Data model.**

- `items`: SKU (unique), name, location, unit, quantity on hand, reorder point.
- `stock_movements`: item, kind (`in`, `out`, `adjustment`), signed quantity change, note, who recorded it, when.
- `low_stock_reports`: one row per daily check, with the low items at that moment.
- `conversations`, `conversation_messages`: each person's conversations with the assistant.
- `users`: people who have signed in, synced from floo.

**API.**

| Method | Path | What |
|---|---|---|
| `GET` | `/api/items?low=true&q=tape` | List items, optionally only low stock or matching a search |
| `GET` | `/api/items/{id}` | An item and its 20 most recent movements |
| `POST` | `/api/items/{id}/movements` | Record `{"kind": "out", "quantity": 2, "note": "job 47"}` |
| `GET` | `/api/openapi.json` | The OpenAPI document |

**Assistant.** The panel in the top bar calls Claude through [Floo's model endpoint](https://getfloo.com/docs/guides/models), so there is no API key to add. Model calls need Floo's Enterprise plan; without it the panel says so and the rest of the app works as before. They work in the deployed app and under `floo dev`, where they bill to your app's dev environment. Change the model in `lib/model.ts`, and what the assistant can do in `lib/assistant.ts`.

**Cron.** `[cron.low-stock]` in `floo.app.toml` runs `scripts/low-stock.ts` at 13:00 UTC every day, in the web service's image with the same database. Run it now with `floo cron run low-stock`.

### Use your own Anthropic key

On a plan without model calls, store your key with `floo env set ANTHROPIC_API_KEY --stdin --secret`. In `lib/model.ts`, have `modelClient` return `new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })` and remove the `anthropic/` prefix from `MODEL`. Floo's monthly limit per person does not apply to those calls, so set a spending limit with Anthropic.

---

Built on [floo](https://getfloo.com): build internal software.
