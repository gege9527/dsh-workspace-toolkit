/**
 * Unit tests for workspace migration guards.
 *
 * Run with: node --test test/
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { releaseIdleSessions } from '../migration/release.js'
import { completeRegistry } from '../migration/registry.js'

async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), 'dsh-wst-migration-'))
  return { home, cleanup: () => rm(home, { recursive: true, force: true }) }
}

/** Host services backed by plain maps; `agents` is a getter like the real one. */
function servicesWith({ agents = {}, entries = {} } = {}) {
  const calls = { dispose: [] }
  const live = new Map(Object.entries(entries))
  return {
    calls,
    live,
    services: {
      get agents() {
        return { get: id => agents[id] }
      },
      sessions: { get: id => live.get(id) },
      store: { get: id => live.get(id) },
    },
  }
}

test('releases an idle Agent and reports it as released', async () => {
  const built = servicesWith({ agents: { 'session-1': { status: 'stopped', dispose: async () => { built.calls.dispose.push('session-1') } } } })
  const result = await releaseIdleSessions(built.services, ['session-1'], { waitMs: 50 })
  assert.deepEqual(result.running, [])
  assert.deepEqual(result.stillOpen, [])
  assert.equal(result.released, 1)
  assert.deepEqual(built.calls.dispose, ['session-1'])
})

test('refuses a running Agent without disposing it', async () => {
  const built = servicesWith({ agents: { 'session-1': { status: 'running', dispose: async () => { built.calls.dispose.push('session-1') } } } })
  const result = await releaseIdleSessions(built.services, ['session-1'], { waitMs: 50 })
  assert.deepEqual(result.running, ['session-1'])
  assert.equal(result.released, 0)
  assert.deepEqual(built.calls.dispose, [])
})

test('reports an entry it could not release', async () => {
  const built = servicesWith()
  built.live.set('session-1', { detach: undefined })
  const result = await releaseIdleSessions(built.services, ['session-1'], { waitMs: 30 })
  assert.deepEqual(result.running, [])
  assert.deepEqual(result.stillOpen, ['session-1'])
})

function fakeRegistry({ adoptPath, adoptId, oldId }) {
  const calls = { created: [], attached: [], detached: [], titles: [], deleted: [], unarchive: [] }
  const rows = []
  const adopted = {
    id: adoptId,
    path: adoptPath,
    title: 'N1 (mine)',
    sessionIds: ['session-existing'],
    attachSession: async (id) => { calls.attached.push(id); adopted.sessionIds.push(id) },
    detachSession: async (id) => { calls.detached.push(id) },
    setTitle: async (title) => { calls.titles.push(title) },
  }
  const old = {
    id: oldId,
    path: '/old/path',
    title: 'N1',
    sessionIds: ['session-a', 'session-b'],
    attachSession: async () => {},
    detachSession: async () => {},
    setTitle: async () => {},
  }
  rows.push(adopted, old)
  const registry = {
    list: () => rows.slice(),
    get: id => rows.find(row => row.id === id),
    create: async (path, title) => {
      calls.created.push({ path, title })
      return { id: 'new', path, title, sessionIds: [], attachSession: async () => {}, detachSession: async () => {}, setTitle: async () => {} }
    },
    insertBefore: async () => {},
    delete: async (id) => { calls.deleted.push(id); const index = rows.findIndex(row => row.id === id); if (index !== -1) rows.splice(index, 1) },
    unarchiveSession: async (id) => { calls.unarchive.push(id) },
  }
  return { registry, calls }
}

function journalFor(overrides) {
  return {
    workspaceId: 'old-workspace',
    adoptWorkspaceId: null,
    workspaceTitle: 'N1',
    oldPath: '/old/path',
    newPath: '/new/path',
    markerTitle: '__marker__',
    newWorkspaceId: null,
    orderedSessionIds: ['session-a', 'session-b'],
    sessions: [],
    state: 'completing',
    ...overrides,
  }
}

test('adopts a workspace the user already created at the target', async (t) => {
  const { home, cleanup } = await makeHome()
  t.after(cleanup)
  const { registry, calls } = fakeRegistry({ adoptPath: '/new/path', adoptId: 'adopted', oldId: 'old-workspace' })
  const journal = journalFor({ adoptWorkspaceId: 'adopted' })
  const entity = await completeRegistry(home, registry, journal, { inline: false })
  assert.equal(entity.id, 'adopted')
  assert.deepEqual(calls.created, [])
  assert.deepEqual(calls.titles, [], 'an adopted workspace keeps its name')
  assert.deepEqual(calls.attached.sort(), ['session-a', 'session-b'])
  assert.deepEqual(calls.deleted, ['old-workspace'])
  assert.equal(journal.newWorkspaceId, 'adopted')
})

test('still refuses a target owned by an unrelated workspace', async (t) => {
  const { home, cleanup } = await makeHome()
  t.after(cleanup)
  const { registry } = fakeRegistry({ adoptPath: '/new/path', adoptId: 'stranger', oldId: 'old-workspace' })
  await assert.rejects(
    () => completeRegistry(home, registry, journalFor({}), { inline: false }),
    error => error.code === 'migration/target-owned',
  )
})

test('migration never rewrites archive state', async (t) => {
  const { home, cleanup } = await makeHome()
  t.after(cleanup)
  const { registry, calls } = fakeRegistry({ adoptPath: '/new/path', adoptId: 'adopted', oldId: 'old-workspace' })
  await completeRegistry(home, registry, journalFor({ adoptWorkspaceId: 'adopted' }), { inline: false })
  assert.deepEqual(calls.unarchive, [])
})