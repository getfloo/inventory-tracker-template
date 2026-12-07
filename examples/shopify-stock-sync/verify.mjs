import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applySnapshot, openLedger } from "./stock-sync.mjs";

const { opening, latest, late } = JSON.parse(readFileSync(new URL("./events.json", import.meta.url), "utf8"));

test("a lost acknowledgement and a late update leave one adjustment", t => {
  const dir = mkdtempSync(join(tmpdir(), "stock-sync-"));
  const path = join(dir, "ledger.sqlite");
  let db = openLedger(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  assert.equal(applySnapshot(db, opening), "applied");
  assert.throws(() => {
    assert.equal(applySnapshot(db, latest), "applied");
    throw new Error("acknowledgement lost after commit");
  }, /acknowledgement lost after commit/);
  db.close();
  db = openLedger(path);

  const retry = applySnapshot(db, latest);
  const older = applySnapshot(db, late);
  assert.equal(retry, "duplicate");
  assert.equal(older, "stale");
  const rows = db.prepare("SELECT event_id, available, change FROM snapshots ORDER BY updated_ms").all();
  assert.deepEqual(rows.map(row => [row.event_id, row.available, row.change]), [
    ["opening-1", 20, 20], ["update-3", 17, -3],
  ]);
  assert.equal(rows.reduce((sum, row) => sum + row.change, 0), rows.at(-1).available);
  t.diagnostic(`retry=${retry} older=${older} adjustments=${rows.length - 1} available=${rows.at(-1).available}`);
});

test("a newer unchanged count advances the cursor and equal-time conflicts require reconciliation", t => {
  const db = openLedger(":memory:");
  t.after(() => db.close());
  applySnapshot(db, opening);
  const unchanged = { ...latest, payload: { ...latest.payload, available: 20 } };
  assert.equal(applySnapshot(db, unchanged), "unchanged");
  assert.equal(applySnapshot(db, late), "stale");
  assert.throws(() => applySnapshot(db, { ...latest, eventId: "conflict" }), /reconcile/);
  assert.equal(db.prepare("SELECT SUM(change) AS total FROM snapshots").get().total, 20);
  const secondLocation = { ...late, payload: { ...late.payload, location_id: "8" } };
  assert.equal(applySnapshot(db, secondLocation), "applied");
  assert.equal(applySnapshot(db, { ...late, shop: "second.example" }), "applied");
});
