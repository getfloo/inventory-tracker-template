import { DatabaseSync } from "node:sqlite";

export function openLedger(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS snapshots (
      shop TEXT NOT NULL,
      item TEXT NOT NULL,
      location TEXT NOT NULL,
      event_id TEXT NOT NULL,
      updated_ms INTEGER NOT NULL,
      available INTEGER NOT NULL,
      change INTEGER NOT NULL,
      PRIMARY KEY (shop, item, location, event_id),
      UNIQUE (shop, item, location, updated_ms)
    ) STRICT;
  `);
  return db;
}

// Input is a normalized inventory_levels/update for one tracked item at one location.
export function applySnapshot(db, { shop, eventId, payload }) {
  const stream = [shop, payload.inventory_item_id, payload.location_id];
  const updated = Date.parse(payload.updated_at);
  const available = payload.available;
  if (![...stream, eventId].every(id => typeof id === "string" && id.length > 0)
      || !Number.isFinite(updated) || !Number.isSafeInteger(available) || available < 0) {
    throw new Error("Expected normalized IDs, a timestamp and a nonnegative available count");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const duplicate = db.prepare(`SELECT 1 FROM snapshots
      WHERE shop = ? AND item = ? AND location = ? AND event_id = ?`).get(...stream, eventId);
    const previous = db.prepare(`SELECT updated_ms, available FROM snapshots
      WHERE shop = ? AND item = ? AND location = ? ORDER BY updated_ms DESC LIMIT 1`).get(...stream);

    let result;
    if (duplicate) {
      result = "duplicate";
    } else if (previous && updated < previous.updated_ms) {
      result = "stale";
    } else if (updated === previous?.updated_ms) {
      if (available !== previous.available) throw new Error("Conflicting counts at the same timestamp: reconcile with source");
      result = "unchanged";
    } else {
      const change = available - (previous?.available ?? 0);
      db.prepare(`INSERT INTO snapshots (shop, item, location, event_id, updated_ms, available, change)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(...stream, eventId, updated, available, change);
      result = change === 0 ? "unchanged" : "applied";
    }
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
