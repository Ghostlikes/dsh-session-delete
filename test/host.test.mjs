import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { constants, zstdCompressSync } from 'node:zlib'
import { apply, deleteSession, readAttachmentIds, ROUTE_PATH } from '../index.js'

const frame = text => zstdCompressSync(Buffer.from(text), {
  params: { [constants.ZSTD_c_checksumFlag]: 1 },
})
const exists = async target => {
  try { await stat(target); return true } catch { return false }
}

test('reads attachment ids across concatenated frames and ignores a torn tail', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsd-read-'))
  try {
    const file = path.join(root, 'session.v4.jsonl.zstd')
    const a = `sha256:${'a'.repeat(64)}`
    const b = `sha256:${'b'.repeat(64)}`
    const bytes = Buffer.concat([
      frame(`{"type":"session"}\n`),
      frame(`{"x":{"attachmentId":"${a}"}}\n`),
      frame(`{"attachmentId":"${b}"}\n`),
      Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00]),
    ])
    await writeFile(file, bytes)
    assert.deepEqual([...await readAttachmentIds(file)].sort(), [a, b])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('deletes a cold session, its subagent logs, exclusive attachments and caches', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsd-delete-'))
  try {
    const home = path.join(root, 'home')
    const ws = path.join(home, 'sessions', '--D-test--')
    const id = 'session-11111111-1111-4111-8111-111111111111'
    const child = '22222222-2222-4222-8222-222222222222'
    const other = 'session-33333333-3333-4333-8333-333333333333'
    const dirs = { [id]: path.join(ws, id), [child]: path.join(ws, child), [other]: path.join(ws, other) }
    for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true })

    const exclusiveA = 'aa' + '0'.repeat(62)
    const sharedB = 'cc' + '2'.repeat(62)
    const exclusiveC = 'dd' + '3'.repeat(62)
    const exclusiveFile = 'bb' + '1'.repeat(62)
    const ref = hex => `sha256:${hex}`

    await writeFile(path.join(dirs[id], 'session.v4.jsonl.zstd'), Buffer.concat([
      frame(`{"type":"session","id":"${id}"}\n`),
      frame(`{"attachmentId":"${ref(exclusiveA)}"}\n{"attachmentId":"${ref(sharedB)}"}\n{"attachmentId":"${ref(exclusiveFile)}"}\n`),
    ]))
    await writeFile(path.join(dirs[child], 'session.v4.jsonl.zstd'), Buffer.concat([
      frame(`{"type":"session","id":"${child}","parentSession":"${id}","origin":"subagent","delegationDepth":1}\n`),
      frame(`{"attachmentId":"${ref(exclusiveC)}"}\n`),
    ]))
    await writeFile(path.join(dirs[other], 'session.v4.jsonl.zstd'), Buffer.concat([
      frame(`{"type":"session","id":"${other}"}\n`),
      frame(`{"attachmentId":"${ref(sharedB)}"}\n`),
    ]))

    const store = path.join(home, 'attachments', 'v1')
    const attachmentPaths = {
      a: path.join(store, 'objects', 'aa', exclusiveA),
      b: path.join(store, 'objects', 'cc', sharedB),
      c: path.join(store, 'objects', 'dd', exclusiveC),
      fileObject: path.join(store, 'file-objects', 'bb', exclusiveFile),
      namedFile: path.join(store, 'files', 'bb', exclusiveFile, 'report.txt'),
    }
    for (const [key, target] of Object.entries(attachmentPaths)) {
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, `bytes-${key}`)
    }

    const requestCache = path.join(home, 'cache', 'attachments', 'request-images', '00', 'variant')
    await mkdir(path.dirname(requestCache), { recursive: true })
    await writeFile(requestCache, 'derived')

    const cacheRoot = path.join(home, 'storages', 'session_projcache')
    const caches = [
      path.join(cacheRoot, 'sessions', `${id}.json`),
      path.join(cacheRoot, 'sessions', `${child}.json`),
      path.join(cacheRoot, 'sessions', `${other}.json`),
      path.join(cacheRoot, 'backup-old', `${id}.json`),
    ]
    for (const target of caches) {
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, '{}')
    }

    const snapshots = [
      { header: { id }, location: { kind: 'jsonl', path: path.join(dirs[id], 'session.v4.jsonl.zstd') } },
      { header: { id: child, parentSession: id, origin: 'subagent', delegationDepth: 1 }, location: { kind: 'jsonl', path: path.join(dirs[child], 'session.v4.jsonl.zstd') } },
      { header: { id: other }, location: { kind: 'jsonl', path: path.join(dirs[other], 'session.v4.jsonl.zstd') } },
    ]

    const calls = []
    const workspace = {
      sessionIds: [id, other],
      async detachSession(target) {
        calls.push(['detach', target])
        this.sessionIds = this.sessionIds.filter(value => value !== target)
      },
    }
    const registry = {
      pinnedSessionIds: [],
      archivedSessionIds: [id],
      async unpinSession(target) { calls.push(['unpin', target]); this.pinnedSessionIds = this.pinnedSessionIds.filter(value => value !== target) },
      async unarchiveSession(target) { calls.push(['unarchive', target]); this.archivedSessionIds = this.archivedSessionIds.filter(value => value !== target) },
      list() { return [workspace] },
    }
    const live = new Set()
    const ctx = {
      workspaceRegistry: registry,
      sessionPersistence: { async list() { return snapshots } },
      get(name) {
        if (name === 'agents') return { get: candidate => live.has(candidate) ? {} : undefined }
        if (name === 'sessions') return { get: () => undefined }
        return undefined
      },
    }

    await assert.rejects(() => deleteSession(ctx, '../outside'), error => error.code === 'INVALID_ID')

    live.add(id)
    await assert.rejects(() => deleteSession(ctx, id), error => error.code === 'SESSION_LIVE')
    assert.equal(await exists(dirs[id]), true)
    assert.equal(calls.length, 0)
    live.delete(id)

    const result = await deleteSession(ctx, id)
    assert.equal(result.ok, true)
    assert.deepEqual(new Set(result.deletedSessionIds), new Set([id, child]))
    assert.equal(result.removedAttachments, 3)
    assert.deepEqual(result.warnings, [])

    assert.equal(await exists(dirs[id]), false)
    assert.equal(await exists(dirs[child]), false)
    assert.equal(await exists(dirs[other]), true)
    assert.equal(await readFile(path.join(dirs[other], 'session.v4.jsonl.zstd')).then(bytes => bytes.length > 0), true)

    assert.equal(await exists(attachmentPaths.a), false)
    assert.equal(await exists(attachmentPaths.c), false)
    assert.equal(await exists(attachmentPaths.fileObject), false)
    assert.equal(await exists(path.join(store, 'files', 'bb', exclusiveFile)), false)
    assert.equal(await exists(attachmentPaths.b), true)
    assert.equal(await exists(requestCache), false)

    assert.equal(await exists(caches[0]), false)
    assert.equal(await exists(caches[1]), false)
    assert.equal(await exists(caches[3]), false)
    assert.equal(await exists(caches[2]), true)

    assert.deepEqual(registry.archivedSessionIds, [])
    assert.deepEqual(workspace.sessionIds, [other])
    assert.ok(calls.some(([name, target]) => name === 'unarchive' && target === id))
    assert.ok(calls.some(([name, target]) => name === 'detach' && target === id))

    // The real JSONL backend derives list() from the stored directories.
    snapshots.splice(0, 2)
    const retry = await deleteSession(ctx, id)
    assert.equal(retry.ok, true)
    assert.equal(retry.alreadyDeleted, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('refuses a live subagent before changing anything', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsd-live-child-'))
  try {
    const home = path.join(root, 'home')
    const ws = path.join(home, 'sessions', '--D-test--')
    const id = 'session-44444444-4444-4444-8444-444444444444'
    const child = '55555555-5555-4555-8555-555555555555'
    for (const dir of [path.join(ws, id), path.join(ws, child)]) {
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'session.v4.jsonl.zstd'), frame('{"type":"session"}\n'))
    }
    const snapshots = [
      { header: { id }, location: { kind: 'jsonl', path: path.join(ws, id, 'session.v4.jsonl.zstd') } },
      { header: { id: child, parentSession: id, origin: 'subagent', delegationDepth: 1 }, location: { kind: 'jsonl', path: path.join(ws, child, 'session.v4.jsonl.zstd') } },
    ]
    const live = new Set([child])
    const ctx = {
      workspaceRegistry: { pinnedSessionIds: [], archivedSessionIds: [], list: () => [] },
      sessionPersistence: { async list() { return snapshots } },
      get(name) {
        if (name === 'agents') return { get: candidate => live.has(candidate) ? {} : undefined }
        if (name === 'sessions') return { get: () => undefined }
        return undefined
      },
    }
    await assert.rejects(() => deleteSession(ctx, id), error => error.code === 'SUBAGENT_LIVE')
    assert.equal(await exists(path.join(ws, id)), true)
    assert.equal(await exists(path.join(ws, child)), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('apply registers the authenticated POST route and returns structured validation errors', async () => {
  let registered
  let cleanedUp = false
  const cleanups = []
  const fake = {
    inject(_names, callback) { callback(fake) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose) },
    connection: {
      fetch: {
        register(route) {
          registered = route
          return async () => { cleanedUp = true }
        },
      },
    },
    sessionPersistence: { async list() { return [] } },
    workspaceRegistry: { pinnedSessionIds: [], archivedSessionIds: [], list: () => [] },
    get() { return undefined },
    logger: { warn() {} },
  }
  apply(fake)
  assert.equal(registered.path, ROUTE_PATH)
  assert.deepEqual(registered.methods, ['POST'])
  assert.equal(registered.requestBody, 'buffered')

  const response = await registered.fetch(new Request(`http://127.0.0.1${ROUTE_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: '../bad' }),
  }))
  assert.equal(response.status, 400)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { ok: false, code: 'INVALID_ID' })

  const badJson = await registered.fetch(new Request(`http://127.0.0.1${ROUTE_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  }))
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).code, 'INVALID_ID')

  for (const dispose of cleanups) await dispose()
  assert.equal(cleanedUp, true)
})
