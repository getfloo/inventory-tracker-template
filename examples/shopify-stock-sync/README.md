# Replay a Shopify stock update after a lost acknowledgement

A warehouse opens with 20 units. The 09:10 snapshot says 17. The worker records a movement of −3, then loses the acknowledgement. The test restarts the worker from disk, replays that delivery and sends a late 09:05 snapshot claiming 19. The item still has 17 units and one adjustment after opening.

## Run locally

With Node.js 22.12+, 24 or 26, run:

```sh
git clone https://github.com/getfloo/inventory-tracker-template.git
cd inventory-tracker-template
node --experimental-sqlite --test examples/shopify-stock-sync/verify.mjs
```

The test prints this line and exits successfully when the persisted movement history adds up:

```text
retry=duplicate older=stale adjustments=1 available=17
```

## What to copy

[events.json](events.json) contains synthetic, normalized inventory-level updates. Each has a shop, an event ID and the item, location, available count and source update time. IDs are strings to preserve their digits. The fixture covers tracked inventory with nonnegative counts. [Shopify inventory-level payload](https://shopify.dev/docs/api/webhooks/latest#list-of-topics-inventory_levels/update)

[stock-sync.mjs](stock-sync.mjs) commits the snapshot, event ID and signed change together in a temporary SQLite ledger. Each shop, item and location has its own history. A newer snapshot advances the timestamp even when stock stays flat. Two different counts at the same timestamp raise a reconciliation error so the caller can fetch the authoritative count.

[verify.mjs](verify.mjs) checks the stored rows after reopening the database. The replay runs entirely on your machine and uses no Shopify store or floo account.

To adapt this to the template’s Postgres inventory, map each stock stream to an item and perform the event check, source-time check and adjustment in the same transaction as the existing movement writer. For a webhook receiver, verify Shopify's signature before constructing the normalized event. [Template inventory rules](../../AGENTS.md) · [Shopify delivery verification](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries) · [Host a private ecommerce inventory and order app on floo](https://getfloo.com/blog/host-ecommerce-inventory-and-order-management)

## Give this to your agent

> Run the stock-sync replay. Add a newer snapshot for location 7 with 15 units, replay it twice and assert that it records exactly one −2 adjustment. Keep location 8 independent.

[MIT license](../../LICENSE)
