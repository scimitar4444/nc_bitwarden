import assert from 'node:assert/strict'
import test from 'node:test'
import { createInFlightRead } from '../src/utils/inFlightRead.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('concurrent reads share one request, but a completed value is never cached', async () => {
  let calls = 0
  const waiting = deferred()
  const read = createInFlightRead(() => { calls++; return waiting.promise }, () => 'synthetic-user')
  const a = read.read(); const b = read.read()
  assert.equal(a, b)
  await Promise.resolve()
  assert.equal(calls, 1)
  waiting.resolve({ example: true })
  await Promise.all([a, b])
  await read.read()
  assert.equal(calls, 2)
})

test('unknown user scope never shares a request', async () => {
  for (const unknown of [null, undefined, '', false, {}, []]) {
    let calls = 0
    const read = createInFlightRead(async () => ++calls, () => unknown)
    await Promise.all([read.read(), read.read()])
    assert.equal(calls, 2)
  }
})

test('a changed user cannot join an earlier user read; its completion cannot clear the new read', async () => {
  let user = 'first'; const jobs = []
  const read = createInFlightRead(() => { const job = deferred(); jobs.push(job); return job.promise }, () => user)
  const first = read.read()
  await Promise.resolve()
  user = 'second'
  const second = read.read()
  await Promise.resolve()
  assert.notEqual(first, second)
  jobs[0].resolve('first')
  await first
  assert.equal(second, read.read())
  jobs[1].resolve('second')
  assert.equal(await second, 'second')
})

test('invalidating for a write/session boundary prevents stale sharing without cancelling unrelated callers', async () => {
  const jobs = []
  const read = createInFlightRead(() => { const job = deferred(); jobs.push(job); return job.promise }, () => 'same-user')
  const first = read.read()
  await Promise.resolve()
  read.invalidate()
  const afterWrite = read.read()
  await Promise.resolve()
  jobs[0].resolve('before')
  await first
  assert.equal(afterWrite, read.read())
  jobs[1].resolve('after')
  assert.equal(await afterWrite, 'after')
})

test('failure releases the slot for a new real request and does not cache errors', async () => {
  let calls = 0
  const read = createInFlightRead(async () => { if (++calls === 1) throw new Error('synthetic'); return true }, () => 'user')
  const pending = [read.read(), read.read()]
  assert.equal((await Promise.allSettled(pending)).every(x => x.status === 'rejected'), true)
  assert.equal(await read.read(), true)
  assert.equal(calls, 2)
})
