import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createInFlightRead } from '../src/utils/inFlightRead.js'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function fixture() {
  const jobs = []; const writes = []; let failureHook
  const axios = {
    interceptors: { response: { use(_, failure) { failureHook = failure } } },
    get(url) { const job = deferred(); jobs.push({ ...job, url }); return job.promise },
    async post(url) { writes.push(url); return { data: { saved: true } } },
  }
  let user = 'synthetic-user'
  const document = { head: { getAttribute: () => user } }
  const source = readFileSync(new URL('../src/services/api.js', import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"]\n/gm, '')
    .replace('export const VaultwardenApi', 'const VaultwardenApi')
  const dependencies = { axios, generateUrl: value => value, createInFlightRead, document,
    window: { dispatchEvent() {} }, isWardenSessionExpiredError: error => error.expired === true,
    WARDEN_SESSION_EXPIRED_EVENT: 'synthetic-expiry', CustomEvent: class { constructor(type) { this.type = type } } }
  const api = Function(...Object.keys(dependencies), `${source};return VaultwardenApi;`)(...Object.values(dependencies))
  return { api, jobs, writes, setUser(value) { user = value }, fail: error => failureHook(error) }
}

test('real API adapter coalesces pending settings only and requests fresh settings afterwards', async () => {
  const f = fixture(); const a = f.api.getSettings(); const b = f.api.getSettings()
  await Promise.resolve()
  assert.equal(f.jobs.length, 1)
  f.jobs[0].resolve({ data: { sso_enabled: true } })
  assert.deepEqual(await a, { sso_enabled: true })
  await b
  const fresh = f.api.getSettings()
  await Promise.resolve()
  assert.equal(f.jobs.length, 2)
  f.jobs[1].resolve({ data: { sso_enabled: false } })
  assert.deepEqual(await fresh, { sso_enabled: false })
})

for (const method of ['saveSettings', 'savePreferences', 'logout']) {
  test(`${method} prevents subsequent settings reads from joining a prior request`, async () => {
    const f = fixture(); const old = f.api.getSettings()
    await Promise.resolve()
    await f.api[method]({ synthetic: true })
    const fresh = f.api.getSettings()
    await Promise.resolve()
    assert.equal(f.jobs.length, 2)
    f.jobs[0].resolve({ data: { old: true } })
    await old
    assert.equal(fresh, f.api.getSettings())
    f.jobs[1].resolve({ data: { fresh: true } })
    assert.deepEqual(await fresh, { fresh: true })
  })
}

test('user change and observed session expiry discard pending sharing without a durable cache', async () => {
  const f = fixture(); const old = f.api.getSettings()
  await Promise.resolve()
  f.setUser('other-synthetic-user')
  const other = f.api.getSettings()
  await Promise.resolve()
  await assert.rejects(f.fail({ expired: true }))
  const afterExpiry = f.api.getSettings()
  await Promise.resolve()
  assert.equal(f.jobs.length, 3)
  f.jobs.forEach((job, i) => job.resolve({ data: { index: i } }))
  assert.deepEqual(await Promise.all([old, other, afterExpiry]), [{ index: 0 }, { index: 1 }, { index: 2 }])
})
