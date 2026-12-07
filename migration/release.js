/**
 * Release idle Sessions before their directories are moved.
 *
 * A Session entry can outlive its Agent: a browser retain, an idle Agent kept
 * resident after a stop, or an entry restored by another owner. Moving log
 * files is safe once that entry is gone, so migration only refuses a Session
 * whose Agent is still running or whose entry cannot be released.
 */
import { forceDetachLiveSession, waitForSessionGone } from '../sessions/evict.js'

function agentOf(services, sessionId) {
  const agents = services && services.agents
  return agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
}

function liveEntry(services, sessionId) {
  const sessions = services && services.sessions
  if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') return undefined
  try {
    return sessions.get(sessionId)
  } catch {
    return undefined
  }
}


/**
 * Report Session liveness without releasing anything.
 * Preflight must stay side-effect free: it refuses only a running Agent and
 * leaves idle entries for the move itself to release.
 * @param services - host services (sessions and agents when available).
 * @param sessionIds - candidate ids.
 * @returns running ids (must abort) and idle ids (released before the move).
 */
export function inspectLiveSessions(services, sessionIds) {
  const running = []
  const idle = []
  for (const sessionId of sessionIds) {
    const agent = agentOf(services, sessionId)
    if (agent !== undefined && agent !== null && agent.status === 'running') running.push(sessionId)
    else if (agent !== undefined && agent !== null) idle.push(sessionId)
    else if (liveEntry(services, sessionId) !== undefined) idle.push(sessionId)
  }
  return { running, idle }
}

/**
 * Drop the idle state of every candidate Session.
 * @param services - host services (sessions and agents when available).
 * @param sessionIds - candidate ids in migration order.
 * @param options - `waitMs` bounds each Agent disposal wait.
 * @returns running ids (must abort), still-open ids (must abort) and the released count.
 */
export async function releaseIdleSessions(services, sessionIds, options) {
  const waitMs = options && typeof options.waitMs === 'number' ? options.waitMs : 3000
  const running = []
  const stillOpen = []
  let released = 0
  for (const sessionId of sessionIds) {
    const agent = agentOf(services, sessionId)
    if (agent !== undefined && agent !== null) {
      if (agent.status === 'running') {
        running.push(sessionId)
        continue
      }
      if (typeof agent.dispose === 'function') {
        try {
          await agent.dispose()
        } catch {
          // The liveness checks below decide whether the Session is really gone.
        }
        await waitForSessionGone(services, sessionId, waitMs)
        released += 1
      }
    }
    let live = liveEntry(services, sessionId)
    if (live !== undefined && live !== null) {
      if (forceDetachLiveSession(services, sessionId)) {
        await waitForSessionGone(services, sessionId, 1000)
        released += 1
      }
      live = liveEntry(services, sessionId)
    }
    if (live !== undefined && live !== null) stillOpen.push(sessionId)
  }
  return { running, stillOpen, released }
}