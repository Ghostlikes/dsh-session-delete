/**
 * Host half of Delete session.
 *
 * DSH's persistence seam has no delete operation, so this plugin owns the
 * complete local deletion: cold session logs, exclusive attachments, derived
 * caches, and the public workspace-registry records. The browser half is only
 * a confirmation UI over this one authenticated route.
 */
import { readFile, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

export const ROUTE_PATH = '/api/dsh-session-delete/delete'

const ZSTD_MAGIC = 0xFD2FB528
const ATTACHMENT_ID = /"attachmentId"\s*:\s*"(sha256:[0-9a-f]{64})"/g
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/

class DeleteError extends Error {
  constructor(code, status, detail = '') {
    super(detail || code)
    this.name = 'SessionDeleteError'
    this.code = code
    this.status = status
    this.detail = detail
  }
}

/**
 * Locate structurally complete Zstandard frames in DSH's concatenated-frame
 * session container. Node's one-shot zstd helpers stop after the first frame,
 * so the container itself must be scanned before decoding each frame.
 * @param {Buffer} buffer complete bytes read from the session artifact.
 * @returns {{start:number,end:number}[]} complete frame ranges in file order.
 */
function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) break
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`invalid Zstandard frame magic at byte ${offset}`)
    }
    offset += 4
    if (offset === buffer.length) break

    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) throw new Error('reserved Zstandard frame-header bit')

    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0
      ? (singleSegment ? 1 : 0)
      : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) break
    offset += remainingHeaderBytes

    let torn = false
    for (;;) {
      if (buffer.length - offset < 3) { torn = true; break }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) throw new Error('reserved Zstandard block type')
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) { torn = true; break }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (torn) break

    if (checksum) {
      if (buffer.length - offset < 4) break
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return frames
}

/**
 * Extract attachment content IDs from one JSONL session artifact.
 * A torn final frame is ignored; complete frames before it are still read.
 * @param {string} filePath absolute path to a `.jsonl.zstd` session artifact.
 * @returns {Promise<Set<string>>} `sha256:<hex>` attachment identifiers.
 */
export async function readAttachmentIds(filePath) {
  const source = await readFile(filePath)
  const frames = scanZstdFrames(source)
  const ids = new Set()
  let carry = ''
  for (const frame of frames) {
    const plain = zstdDecompressSync(source.subarray(frame.start, frame.end))
    const text = carry + plain.toString('utf8')
    ATTACHMENT_ID.lastIndex = 0
    let match
    while ((match = ATTACHMENT_ID.exec(text)) !== null) ids.add(match[1])
    carry = text.slice(-4096)
  }
  return ids
}

function errorResponse(code, status, detail = '') {
  return Response.json(
    { ok: false, code, ...(detail ? { detail } : {}) },
    { status, headers: { 'cache-control': 'no-store' } },
  )
}

function isSubagent(header) {
  return header.origin === 'subagent'
    || (typeof header.delegationDepth === 'number' && header.delegationDepth > 0)
}

/**
 * Remove projection-cache entries for the given session ids. Cache cleanup is
 * best effort and never blocks deletion of the authoritative log.
 */
async function removeProjectionCache(home, ids, warnings) {
  const root = path.join(home, 'storages', 'session_projcache')
  const names = new Set()
  for (const id of ids) {
    names.add(`${id}.json`)
    if (id.startsWith('session-')) names.add(`${id.slice('session-'.length)}.json`)
  }
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return
    warnings.push(`projection cache: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const walk = async (dir) => {
    let children
    try {
      children = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      warnings.push(`projection cache: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    for (const entry of children) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile() && names.has(entry.name)) {
        try {
          await rm(full, { force: true, maxRetries: 2, retryDelay: 80 })
        } catch (error) {
          warnings.push(`projection cache: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory()) await walk(path.join(root, entry.name))
  }
}

/**
 * Find attachment objects referenced by the deleted logs and by no other
 * stored session. Any unreadable other session makes the result unknown, so
 * no attachment is removed in that case.
 */
async function exclusiveAttachments(snapshots, deleteIds, targets) {
  const targetRefs = new Set()
  for (const target of targets) {
    for (const id of await readAttachmentIds(target.file)) targetRefs.add(id)
  }
  if (targetRefs.size === 0) return []

  const remaining = new Set(targetRefs)
  for (const snapshot of snapshots) {
    if (remaining.size === 0) break
    if (deleteIds.has(snapshot.header.id)) continue
    const location = snapshot.location
    if (location?.kind !== 'jsonl' || typeof location.path !== 'string') continue
    for (const id of await readAttachmentIds(location.path)) remaining.delete(id)
  }
  return [...remaining]
}

async function removeExclusiveAttachments(home, attachmentIds, warnings) {
  const store = path.join(home, 'attachments', 'v1')
  for (const ref of attachmentIds) {
    const hex = ref.slice('sha256:'.length)
    if (!/^[0-9a-f]{64}$/.test(hex)) continue
    const prefix = hex.slice(0, 2)
    for (const candidate of [
      path.join(store, 'objects', prefix, hex),
      path.join(store, 'file-objects', prefix, hex),
      path.join(store, 'files', prefix, hex),
    ]) {
      try {
        await rm(candidate, { recursive: true, force: true, maxRetries: 2, retryDelay: 80 })
      } catch (error) {
        warnings.push(`attachment ${ref}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  // Request-image variants are regenerable cache entries. Clearing the cache
  // cannot affect any active session's durable attachments.
  try {
    await rm(path.join(home, 'cache', 'attachments', 'request-images'), {
      recursive: true, force: true, maxRetries: 2, retryDelay: 80,
    })
  } catch (error) {
    warnings.push(`request-image cache: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Remove archive, pin, and workspace-accounting records through public registry APIs. */
async function cleanRegistry(registry, ids) {
  for (const id of ids) {
    try {
      if (registry.pinnedSessionIds.includes(id)) await registry.unpinSession(id)
      if (registry.archivedSessionIds.includes(id)) await registry.unarchiveSession(id)
      for (const workspace of registry.list()) {
        if (workspace.sessionIds.includes(id)) await workspace.detachSession(id)
      }
    } catch (error) {
      throw new DeleteError(
        'REGISTRY_CLEANUP_FAILED',
        500,
        error instanceof Error ? error.message : String(error),
      )
    }
  }
}

/**
 * Perform one deletion. Exported for focused tests; the HTTP route below is
 * the only production caller.
 * @param {any} ctx injected Host context carrying persistence and workspace registry.
 * @param {unknown} rawSessionId caller-supplied session id.
 */
export async function deleteSession(ctx, rawSessionId) {
  if (typeof rawSessionId !== 'string' || !SESSION_ID.test(rawSessionId)) {
    throw new DeleteError('INVALID_ID', 400)
  }
  const id = rawSessionId
  const registry = ctx.workspaceRegistry
  const persistence = ctx.sessionPersistence
  const agents = ctx.get?.('agents')
  const sessions = ctx.get?.('sessions')
  const isLive = candidate => Boolean(agents?.get(candidate) || sessions?.get(candidate))

  // A live Agent owns an open writer and in-process resources that this
  // plugin cannot safely dispose through a public API. Refuse without writes.
  if (isLive(id)) throw new DeleteError('SESSION_LIVE', 409)

  let snapshots
  try {
    snapshots = await persistence.list()
  } catch (error) {
    throw new DeleteError('DELETE_FAILED', 500, error instanceof Error ? error.message : String(error))
  }
  const byId = new Map(snapshots.map(snapshot => [snapshot.header.id, snapshot]))
  const primary = byId.get(id)
  if (!primary) {
    // Idempotent retry, including clearing records left by an interrupted run.
    await cleanRegistry(registry, [id])
    return { ok: true, alreadyDeleted: true, deletedSessionIds: [] }
  }

  // Hidden subagent logs belong to the visible session that owns them. Forked
  // or seeded copies are independent sessions and are not cascaded.
  const deleteIds = new Set([id])
  let changed = true
  while (changed) {
    changed = false
    for (const snapshot of snapshots) {
      const header = snapshot.header
      if (deleteIds.has(header.id)) continue
      if (header.parentSession && deleteIds.has(header.parentSession) && isSubagent(header)) {
        deleteIds.add(header.id)
        changed = true
      }
    }
  }
  for (const candidate of deleteIds) {
    if (isLive(candidate)) {
      throw new DeleteError(candidate === id ? 'SESSION_LIVE' : 'SUBAGENT_LIVE', 409)
    }
  }

  const targets = []
  for (const candidate of deleteIds) {
    const snapshot = byId.get(candidate)
    const location = snapshot?.location
    if (location?.kind !== 'jsonl' || typeof location.path !== 'string') {
      throw new DeleteError('UNSUPPORTED_LAYOUT', 422, candidate)
    }
    const file = path.resolve(location.path)
    const dir = path.dirname(file)
    const workspaceDir = path.dirname(dir)
    const sessionsRoot = path.dirname(workspaceDir)
    if (path.basename(dir) !== candidate || path.basename(sessionsRoot) !== 'sessions') {
      throw new DeleteError('UNSUPPORTED_LAYOUT', 422, candidate)
    }
    targets.push({ id: candidate, file, dir, home: path.dirname(sessionsRoot) })
  }
  const home = targets[0].home
  if (targets.some(target => target.home !== home)) {
    throw new DeleteError('UNSUPPORTED_LAYOUT', 422, 'multiple DSH homes')
  }

  const warnings = []
  let attachmentIds = []
  try {
    attachmentIds = await exclusiveAttachments(snapshots, deleteIds, targets)
  } catch (error) {
    warnings.push(`attachment scan skipped: ${error instanceof Error ? error.message : String(error)}`)
  }

  await removeProjectionCache(home, deleteIds, warnings)

  // Remove owned children first and the visible session last, so a partial
  // failure leaves the primary session retryable.
  const ordered = [...targets.filter(target => target.id !== id), ...targets.filter(target => target.id === id)]
  for (const target of ordered) {
    try {
      await rm(target.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
    } catch (error) {
      throw new DeleteError(
        'FILE_DELETE_FAILED',
        500,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  if (attachmentIds.length > 0) await removeExclusiveAttachments(home, attachmentIds, warnings)
  await cleanRegistry(registry, [...deleteIds])

  return {
    ok: true,
    alreadyDeleted: false,
    deletedSessionIds: [...deleteIds],
    removedAttachments: attachmentIds.length,
    warnings,
  }
}

export function apply(ctx) {
  let busy = false
  ctx.inject(['connection', 'webServer', 'sessionPersistence', 'workspaceRegistry'], (injected) => {
    injected.effect(() => {
      const dispose = injected.connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          if (busy) return errorResponse('BUSY', 409)
          let body
          try {
            body = await request.json()
          } catch {
            return errorResponse('INVALID_ID', 400)
          }
          busy = true
          try {
            const result = await deleteSession(injected, body?.sessionId)
            return Response.json(result, { headers: { 'cache-control': 'no-store' } })
          } catch (error) {
            if (error instanceof DeleteError) {
              return errorResponse(error.code, error.status, error.detail)
            }
            injected.logger?.warn?.(`session-delete: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
            return errorResponse('DELETE_FAILED', 500, error instanceof Error ? error.message : String(error))
          } finally {
            busy = false
          }
        },
      })
      return () => { void dispose() }
    }, 'session-delete: authenticated delete route')
  })
}
