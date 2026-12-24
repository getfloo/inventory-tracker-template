# Your inventory job timed out. Which listings actually changed?

A seller sends a quantity of two to five offers for one SKU. The response for A goes missing. B comes back rejected. Reading two on A tells the seller what the listing shows, but cannot establish which request set it.

This is a fake marketplace and a disposable Postgres database. [StockStuds](https://dev.to/pdonohoe/how-a-lego-seller-turns-orders-from-three-marketplaces-into-one-pick-list-26np) is a separate example of reviewing listing matches before changes. The timeout here is fictional.

## Run the replay

Use Node.js 24 and PostgreSQL 17 with `initdb` and `pg_ctl` on your path. Run as a regular user on macOS or Linux.

```sh
git clone https://github.com/getfloo/inventory-tracker-template.git
cd inventory-tracker-template
npm ci --ignore-scripts --no-audit --no-fund
bash examples/marketplace-timeout/check.sh
```

The script starts Postgres on a private Unix socket and removes the cluster on exit. It uses no Floo or marketplace credentials.

```text
A: observed-match, no receipt. B: review-rejection.
C: stale at 5s, observed-match at 15s.
D: wait at 29s, review-ambiguous at 30s. No resend.
E: version 8 supersedes 7 between read and commit. No stale result saved.
```

## What can the worker safely conclude?

[eBay documents a status for each attempted SKU or offer](https://developer.ebay.com/api-docs/sell/static/inventory/bulk-updates.html). Its inventory and offer quantities can both affect the displayed amount. The fake service models one quantity per offer and omits allocation rules.

- A and B keep the requested quantity and stock version separate from the receipt, observation and observation time. A rejection goes to review.
- C catches up on the next read. D is still stale at the deadline. An older observation cannot reset the clock. The 30 seconds are a test policy, not a marketplace guarantee.
- For E, a second connection commits a sale after the remote read. The worker locks the current stock version before it records an outcome. Version 7 is obsolete, even though the observed quantity matches. If the worker gets the lock first, the competing `NOWAIT` lock fails with `55P03` until the transaction ends.

The [test](verify.mjs) makes five fake submissions and no retries. It guards the local decision only. A late remote write can still arrive after a sale. Serialize dispatch per listing, reconcile unknown outcomes and use provider version conditions or idempotency keys where supported. Keep the original request for review. The template's inventory and movement history stay untouched.

## Try one change

Ask your agent to make D return two at second 29. Check that D becomes an observed match, B stays rejected and the number of submissions stays at five.

[Incoming supplier retries](https://getfloo.com/docs/guides/retry-nightly-supplier-sync) · [MIT license](../../LICENSE)
