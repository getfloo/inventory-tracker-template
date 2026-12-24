// Standalone local fixture. No template tables, credentials or marketplace calls.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import postgres from 'postgres'

const socket = process.argv[2]
if (!/^\/tmp\/offer-replay\.[a-zA-Z0-9]+$/.test(socket) || !existsSync(socket + '/db/postmaster.pid'))
  throw new Error('Run bash examples/marketplace-timeout/check.sh')

const connect = () => postgres({ host: socket, user: 'tester', database: 'postgres', max: 1 })
const worker = connect()
const sales = connect()

// One SKU, two offers. Times are seconds on a synthetic clock.
const marketplace = {
  writes: 0,
  quantities: new Map(['A', 'B', 'C', 'D', 'E'].map(offer => [offer, 5])),
  submit(offer, desired, reject = false) {
    this.writes++
    if (reject) return 'rejected'
    this.quantities.set(offer, desired)
    return null // committed remotely, but no receipt arrived
  },
  read(offer, at, stale = false) {
    return { offer, at, seen: stale ? 5 : this.quantities.get(offer) }
  },
}

async function submit(offer, reject = false) {
  // Save the intent first. Never hold the database lock during a remote call.
  const [intent] = await worker`
    insert into attempts (offer, version, desired, sent_at)
    select ${offer}, version, 2, 100 from stock_head where sku = 'BRICK' returning *`
  const receipt = marketplace.submit(offer, intent.desired, reject)
  if (receipt) {
    await worker`update attempts set receipt = ${receipt}
      where offer = ${offer} and version = ${intent.version}`
  }
  return intent.version
}

async function reconcile(version, { offer, at, seen }, afterCheck = null) {
  return worker.begin(async tx => {
    // A concurrent sale must update this same row. Read its version under lock.
    const [current] = await tx`select version from stock_head where sku = 'BRICK' for update`
    const [intent] = await tx`select * from attempts
      where offer = ${offer} and version = ${version} for update`
    if (!intent || at < intent.sent_at) throw new Error('invalid observation')
    if (current.version !== version) return 'superseded'
    if (intent.checked_at !== null && at <= intent.checked_at) return intent.state
    if (intent.state !== 'pending' && intent.state !== 'wait-readback') return intent.state

    let state = 'review-ambiguous'
    if (intent.receipt === 'rejected') state = 'review-rejection'
    else if (seen === intent.desired) state = 'observed-match'
    else if (at - intent.sent_at < 30) state = 'wait-readback'

    if (afterCheck) await afterCheck()
    await tx`update attempts set observed = ${seen}, checked_at = ${at}, state = ${state}
      where offer = ${offer} and version = ${version}`
    return state
  })
}

async function start() {
  await worker`create table stock_head (sku text primary key, version integer not null)`
  await worker`insert into stock_head values ('BRICK', 7)`
  await worker`create table attempts (
    offer text, version integer, desired integer not null, sent_at integer not null,
    receipt text, observed integer, checked_at integer, state text not null default 'pending',
    primary key (offer, version)
  )`
}

async function replay() {
  const a = await submit('A')
  const b = await submit('B', true)
  // The other race order: once the check holds the lock, a sale cannot slip
  // between that check and the result update. NOWAIT makes the test deterministic.
  const concurrentSale = async () => {
    await assert.rejects(
      sales`select version from stock_head where sku = 'BRICK' for update nowait`,
      { code: '55P03' },
    )
  }
  assert.equal(await reconcile(a, marketplace.read('A', 105), concurrentSale), 'observed-match')
  assert.equal(await reconcile(b, marketplace.read('B', 105)), 'review-rejection')
  const rows = await worker`select * from attempts order by offer`
  assert.deepEqual(rows.map(r => [r.offer, r.desired, r.receipt, r.observed, r.checked_at]), [
    ['A', 2, null, 2, 105], ['B', 2, 'rejected', 5, 105],
  ])
  console.log('A: observed-match, no receipt. B: review-rejection.')

  const c = await submit('C')
  assert.equal(await reconcile(c, marketplace.read('C', 105, true)), 'wait-readback')
  assert.equal(await reconcile(c, marketplace.read('C', 115)), 'observed-match')
  console.log('C: stale at 5s, observed-match at 15s.')

  // Polling does not reset the deadline. An older response cannot undo a later check.
  const d = await submit('D')
  assert.equal(await reconcile(d, marketplace.read('D', 105, true)), 'wait-readback')
  assert.equal(await reconcile(d, marketplace.read('D', 129, true)), 'wait-readback')
  assert.equal(await reconcile(d, marketplace.read('D', 120)), 'wait-readback')
  assert.equal(await reconcile(d, marketplace.read('D', 130, true)), 'review-ambiguous')
  assert.equal(await reconcile(d, marketplace.read('D', 131)), 'review-ambiguous')
  console.log('D: wait at 29s, review-ambiguous at 30s. No resend.')

  // Race: read the remote quantity, then commit a sale on a second connection.
  const version = await submit('E')
  const observation = marketplace.read('E', 105)
  const [sale] = await sales`update stock_head set version = version + 1
    where sku = 'BRICK' returning version`
  assert.equal(sale.version, 8)
  assert.equal(await reconcile(version, observation), 'superseded')
  const [old] = await worker`select state, observed, checked_at from attempts where offer = 'E'`
  assert.deepEqual([old.state, old.observed, old.checked_at], ['pending', null, null])
  assert.equal(marketplace.writes, 5)
  console.log('E: version 8 supersedes 7 between read and commit. No stale result saved.')
}

try {
  await start()
  await replay()
} finally {
  await Promise.all([worker.end(), sales.end()])
}
