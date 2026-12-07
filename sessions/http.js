/**
 * Shared HTTP plumbing for the archived-session endpoints.
 *
 * Zero dependencies: plain node: builtins only. Every failure carries a stable
 * `code` so the browser half can map it to localized copy.
 */

/** Request bodies are tiny id lists or cursors; anything larger is a bug. */
export const MAX_BODY_BYTES = 64 * 1024

/** Error with a stable machine code. */
export function httpError(code, message, extra) {
  const error = new Error(message)
  error.code = code
  if (extra !== undefined) error.details = extra
  return error
}

function isJsonObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Read and parse a JSON request body, bounded by `limit` bytes.
 * @param request - the incoming request stream.
 * @param limit - maximum accepted byte length.
 * @returns the parsed body, or `{}` for an empty body.
 */
export async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  const chunks = []
  let total = 0
  await new Promise((resolve, reject) => {
    request.on('data', (chunk) => {
      total += chunk.length
      if (total > limit) {
        reject(httpError('sessions/body-too-large', 'request body exceeds ' + String(limit) + ' bytes'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', resolve)
    request.on('error', reject)
  })
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim() === '') return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw httpError('sessions/bad-json', 'invalid JSON body')
  }
  if (!isJsonObject(parsed)) throw httpError('sessions/bad-json', 'JSON body must be an object')
  return parsed
}

/**
 * Write one JSON response.
 * @param response - the outgoing response.
 * @param statusCode - HTTP status.
 * @param value - JSON-serializable payload.
 */
export function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(value) + '\n')
}

/**
 * Refuse a request whose Origin belongs to a different page than the Host it
 * was sent to. DSH is routinely reached over a LAN address
 * (http://192.168.x.x:3080), so a hard-coded loopback allow-list refuses every
 * archived-session call from such a page; comparing Origin against Host keeps
 * third-party pages from driving these endpoints without any configuration or
 * address assumptions. A request with no Origin header (curl, same-origin GET)
 * is admitted.
 * @param request - the incoming request.
 * @returns null when the request is same-origin, otherwise the refusal code.
 */
export function localityViolation(request) {
  const headers = (request && request.headers) || {}
  const origin = headers.origin
  if (typeof origin !== 'string' || origin === '' || origin === 'null') return null
  let originHost
  try {
    originHost = new URL(origin).host
  } catch {
    return 'sessions/bad-origin'
  }
  const host = headers.host
  if (typeof host !== 'string' || host === '') return 'sessions/bad-origin'
  if (originHost.toLowerCase() !== host.toLowerCase()) return 'sessions/bad-origin'
  return null
}
