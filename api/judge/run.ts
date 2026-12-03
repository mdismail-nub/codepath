// CodePath — Vercel serverless function: POST /api/judge/run.
//
// SELF-CONTAINED BY DESIGN (do not add imports from ../../src or anywhere
// outside api/): a previous project crashed on Vercel with
// FUNCTION_INVOCATION_FAILED because the function imported shared src code.
// This file inlines everything it needs and imports nothing outside api/.
//
// Security model — hidden test cases never leave the server:
//   * The CLIENT only ever sends { problemId, languageKey, source, mode,
//     submissionId, contestId, idToken }. It never sends test cases and
//     never receives hidden ones.
//   * Contest submissions (contestId set) are gated server-side: the
//     contest must exist, contain the problem, be running right now
//     (server time), and the caller must be registered — a submission
//     after the contest ends is rejected before any judging. After a
//     judged contest submission, the function recomputes the contest's
//     standings document (contestStandings/{contestId}).
//   * The function verifies the caller's Firebase ID token OFFLINE: the
//     RS256 signature is checked locally against Google's public JWKS
//     (fetched once per process and cached), plus iss / aud / exp checks.
//     If keys cannot be fetched, auth fails closed (401).
//   * The function signs in as a dedicated SERVICE user (admin role in
//     Firestore) to read problems, hiddenTestCases, and manage verdicts.
//   * Submit-mode binds execution to the exact stored submission code and
//     language, claims pending -> judging atomically via Firestore
//     currentDocument.updateTime precondition (fail-closed), and strips
//     all stdout / stderr / compileOutput / hidden case details from the
//     submit response and persisted error fields.
//   * User code is executed ONLY by Judge0 (sandboxed, network-isolated),
//     never in this process and never in the browser.
//   * No fake verdicts: if Judge0 is unreachable or a case cannot be
//     judged, the submission is marked 'internal-error' and the caller
//     gets HTTP 502.

import { createHash, createPublicKey, createVerify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

interface AppletFirebaseConfig {
  apiKey?: string
  projectId?: string
  firestoreDatabaseId?: string
}

let cachedAppletConfig: AppletFirebaseConfig | null = null
function loadAppletConfig(): AppletFirebaseConfig {
  if (cachedAppletConfig) return cachedAppletConfig
  try {
    const configPath = resolve(process.cwd(), 'firebase-applet-config.json')
    if (existsSync(configPath)) {
      cachedAppletConfig = JSON.parse(readFileSync(configPath, 'utf8')) as AppletFirebaseConfig
      return cachedAppletConfig
    }
  } catch {
    // Ignore malformed or unreadable config file and fall back to env vars.
  }
  cachedAppletConfig = {}
  return cachedAppletConfig
}

function isUsableValue(val: unknown): val is string {
  if (typeof val !== 'string') return false
  const trimmed = val.trim()
  return trimmed.length > 0 && !trimmed.includes('YOUR_') && trimmed !== 'remixed-project-id'
}

/**
 * Resolve Firebase project, API key, and database ID for server functions.
 * Only inherits fields (including `firestoreDatabaseId`) from the bundled
 * `firebase-applet-config.json` when `VITE_FIREBASE_PROJECT_ID` is unset
 * or matches the bundled project ID. Prevents targeting the sandbox named
 * database when deployed against another project such as `codepath-3c65b`.
 */
export function resolveServerFirebaseConfig(
  env: Record<string, string | undefined>,
  cfg: AppletFirebaseConfig,
): { projectId: string; apiKey: string; databaseId: string } {
  const envProjectId = isUsableValue(env.VITE_FIREBASE_PROJECT_ID)
    ? env.VITE_FIREBASE_PROJECT_ID.trim()
    : ''
  const cfgProjectId = isUsableValue(cfg.projectId) ? cfg.projectId.trim() : ''
  const allowCfgFallback = !envProjectId || envProjectId === cfgProjectId

  const pick = (envVal: string | undefined, cfgVal: string | undefined): string => {
    if (isUsableValue(envVal)) return envVal.trim()
    return allowCfgFallback && isUsableValue(cfgVal) ? cfgVal.trim() : ''
  }

  const projectId = envProjectId || (allowCfgFallback ? cfgProjectId : '')
  const apiKey = pick(env.VITE_FIREBASE_API_KEY, cfg.apiKey)
  const rawDb = pick(env.VITE_FIREBASE_DATABASE_ID, cfg.firestoreDatabaseId)
  const databaseId = rawDb && rawDb !== '(default)' ? rawDb : '(default)'
  return { projectId, apiKey, databaseId }
}

export const config = { maxDuration: 60 }

const MAX_SOURCE_BYTES = 64 * 1024
const MAX_TEST_CASES = 20
const RATE_LIMIT = 10 // requests per caller per minute
const IP_BURST_LIMIT = 40 // pre-auth burst guard per IP per minute
const RATE_WINDOW_MS = 60_000
const CASE_DEADLINE_MS = 20_000
const HANDLER_BUDGET_MS = 50_000 // stop starting new cases after this
const FETCH_TIMEOUT_MS = 10_000
const JUDGE0_HTTP_TIMEOUT_MS = 12_000
const JUDGE0_MAX_RETRIES = 2
const JUDGE0_CONCURRENCY = 2
const TRUNCATE_LEN = 2048

// --- Languages ------------------------------------------------------------
export interface JudgeLanguage {
  key: string
  judge0Id: number
  name: string
}
export const LANGUAGES: JudgeLanguage[] = [
  { key: 'cpp17', judge0Id: 54, name: 'C++17' },
  { key: 'python3', judge0Id: 71, name: 'Python 3' },
  { key: 'java17', judge0Id: 91, name: 'Java 17' },
]
export function getLanguage(key: string): JudgeLanguage | undefined {
  return LANGUAGES.find((l) => l.key === key)
}

// --- Verdicts --------------------------------------------------------------
type VerdictStatus =
  | 'pending'
  | 'judging'
  | 'accepted'
  | 'wrong-answer'
  | 'time-limit-exceeded'
  | 'memory-limit-exceeded'
  | 'compilation-error'
  | 'runtime-error'
  | 'internal-error'

const VERDICT_LABEL: Record<VerdictStatus, string> = {
  pending: 'Pending',
  judging: 'Judging',
  accepted: 'Accepted',
  'wrong-answer': 'Wrong Answer',
  'time-limit-exceeded': 'Time Limit Exceeded',
  'memory-limit-exceeded': 'Memory Limit Exceeded',
  'compilation-error': 'Compilation Error',
  'runtime-error': 'Runtime Error',
  'internal-error': 'Internal Error',
}

export function judge0ToVerdict(statusId: number, description: string, stderr: string): VerdictStatus {
  const text = `${description} ${stderr}`.toLowerCase()
  if (text.includes('memory limit')) return 'memory-limit-exceeded'
  if (/(^|\n)\s*(syntaxerror|indentationerror):/.test(text)) return 'compilation-error'
  switch (statusId) {
    case 1:
    case 2:
      return 'judging'
    case 3:
      return 'accepted'
    case 4:
      return 'wrong-answer'
    case 5:
      return 'time-limit-exceeded'
    case 6:
      return 'compilation-error'
    case 13:
    case 14:
      return 'internal-error'
    default:
      return 'runtime-error'
  }
}

export function outputsMatch(actual: string, expected: string): boolean {
  const norm = (s: string) =>
    s
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/g, ''))
      .join('\n')
      .replace(/\n+$/g, '')
  return norm(actual) === norm(expected)
}

// --- Small helpers ---------------------------------------------------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const b64encode = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const b64decode = (s: string | null | undefined): string => {
  if (!s) return ''
  try {
    return Buffer.from(s, 'base64').toString('utf8')
  } catch {
    return ''
  }
}
const sanitizeServiceError = (msg: string): string =>
  msg.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 256) || 'Judge service error.'

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new Error(`Upstream request timed out after ${Math.round(timeoutMs / 1000)}s.`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// --- Rate limiting (in-memory + Firestore-backed shared bucket) ------------
const rateMap = new Map<string, number[]>()
function checkMemoryRateLimit(key: string, limitCount: number): boolean {
  const now = Date.now()
  if (rateMap.size > 500) {
    for (const [k, timestamps] of rateMap.entries()) {
      const active = timestamps.filter((t) => now - t < RATE_WINDOW_MS)
      if (active.length === 0) rateMap.delete(k)
      else rateMap.set(k, active)
    }
  }
  const hits = (rateMap.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS)
  if (hits.length >= limitCount) {
    rateMap.set(key, hits)
    return true
  }
  hits.push(now)
  rateMap.set(key, hits)
  return false
}

let rateLimitRulesFallbackWarned = false

async function checkSharedRateLimit(
  projectId: string,
  serviceTokenValue: string,
  key: string,
  databaseId: string,
  nowMs: number,
  limitCount = RATE_LIMIT,
): Promise<boolean> {
  // Fast in-memory gate first.
  if (checkMemoryRateLimit(key, limitCount)) return true

  const docId = createHash('sha256').update(key).digest('hex').slice(0, 40)
  const docPath = `judgeRateLimits/${docId}`

  for (let attempt = 0; attempt < 2; attempt++) {
    let existingDoc: Record<string, unknown> | null = null
    try {
      existingDoc = await firestoreGet(projectId, serviceTokenValue, docPath, databaseId)
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 404) {
        existingDoc = null
      } else if (status === 403) {
        if (!rateLimitRulesFallbackWarned) {
          rateLimitRulesFallbackWarned = true
          console.warn(
            '[judge] judgeRateLimits Firestore collection denied (403); using in-memory limiter until rules are published.',
          )
        }
        return false
      } else {
        return false
      }
    }

    const decoded = existingDoc
      ? decodeDoc(existingDoc as { fields?: Record<string, FirestoreValue> })
      : null
    const windowStartMs =
      decoded && typeof decoded.windowStartMs === 'number' ? decoded.windowStartMs : nowMs
    const inSameWindow = decoded !== null && nowMs - windowStartMs < RATE_WINDOW_MS
    const currentCount = inSameWindow && typeof decoded.count === 'number' ? decoded.count : 0

    if (currentCount >= limitCount) {
      return true
    }

    const nextWindowStart = inSameWindow ? windowStartMs : nowMs
    const nextCount = currentCount + 1
    const updateTime =
      existingDoc && typeof existingDoc.updateTime === 'string'
        ? existingDoc.updateTime
        : undefined

    try {
      await firestorePatchDocument(
        projectId,
        serviceTokenValue,
        docPath,
        {
          count: nextCount,
          windowStartMs: nextWindowStart,
          updatedAtMs: nowMs,
        },
        databaseId,
        existingDoc ? { updateTime } : { exists: false },
      )
      return false
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 403) {
        if (!rateLimitRulesFallbackWarned) {
          rateLimitRulesFallbackWarned = true
          console.warn(
            '[judge] judgeRateLimits Firestore write denied (403); using in-memory limiter until rules are published.',
          )
        }
        return false
      }
      if (status === 400 || status === 409 || status === 412) {
        // Optimistic concurrency collision; retry once.
        continue
      }
      return false
    }
  }
  return false
}

// --- Caller auth: OFFLINE Firebase ID token verification -----------------
const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'

interface Jwks {
  keys: Array<{
    kid: string
    kty: string
    alg?: string
    use?: string
    n: string
    e: string
  }>
}

let jwksCache: Jwks | null = null
let jwksPromise: Promise<Jwks> | null = null

async function fetchJwks(): Promise<Jwks> {
  if (jwksCache) return jwksCache
  if (!jwksPromise) {
    jwksPromise = (async () => {
      const res = await fetchWithTimeout(JWKS_URL, {}, FETCH_TIMEOUT_MS)
      if (!res.ok) throw new Error('Could not load token signing keys.')
      const data = (await res.json()) as Jwks
      if (!Array.isArray(data.keys) || data.keys.length === 0) {
        throw new Error('Token signing keys are empty.')
      }
      jwksCache = data
      return data
    })()
    jwksPromise.catch(() => {
      jwksPromise = null
    })
  }
  return jwksPromise
}

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/**
 * Verify an RS256 Firebase ID token against a JWKS. Returns the uid (`sub`)
 * and the token's expiry (ms since epoch). Throws on any failure.
 */
export function verifyJwtWithJwks(
  idToken: string,
  jwks: Jwks,
  projectId: string,
): { uid: string; expiresAt: number } {
  const parts = idToken.split('.')
  if (parts.length !== 3) throw new Error('Invalid sign-in token.')
  let header: Record<string, unknown>
  let payload: Record<string, unknown>
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8')) as Record<string, unknown>
    payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8')) as Record<string, unknown>
  } catch {
    throw new Error('Invalid sign-in token.')
  }
  if (header.alg !== 'RS256') throw new Error('Invalid sign-in token.')
  const kid = typeof header.kid === 'string' ? header.kid : ''
  const key = jwks.keys.find((k) => k.kid === kid)
  if (!key) throw new Error('Unknown token signing key.')
  let publicKey
  try {
    publicKey = createPublicKey({ key, format: 'jwk' })
  } catch {
    throw new Error('Invalid sign-in token.')
  }
  let signature: Buffer
  try {
    signature = b64urlDecode(parts[2])
  } catch {
    throw new Error('Invalid sign-in token.')
  }
  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${parts[0]}.${parts[1]}`)
  if (!verifier.verify(publicKey, signature)) throw new Error('Invalid sign-in token.')
  const issuer = `https://securetoken.google.com/${projectId}`
  if (payload.iss !== issuer) throw new Error('Sign-in token was issued by a different project.')
  const aud = payload.aud
  const audOk = aud === projectId || (Array.isArray(aud) && aud.includes(projectId))
  if (!audOk) throw new Error('Sign-in token was issued for a different project.')
  const exp = typeof payload.exp === 'number' ? payload.exp : NaN
  if (Number.isNaN(exp) || exp * 1000 <= Date.now()) throw new Error('Sign-in token has expired.')
  const uid = typeof payload.sub === 'string' ? payload.sub : ''
  if (!uid) throw new Error('Sign-in token has no user id.')
  return { uid, expiresAt: exp * 1000 }
}

interface CachedToken {
  uid: string
  expiresAt: number
}
const tokenCache = new Map<string, CachedToken>()
const TOKEN_CACHE_MAX = 500
const TOKEN_CACHE_MAX_TTL_MS = 10 * 60_000

function tokenCacheKey(idToken: string): string {
  return createHash('sha256').update(idToken).digest('hex')
}

async function verifyIdToken(idToken: string, projectId: string): Promise<string> {
  const key = tokenCacheKey(idToken)
  const cached = tokenCache.get(key)
  if (cached) {
    if (cached.expiresAt > Date.now()) return cached.uid
    tokenCache.delete(key)
  }
  const jwks = await fetchJwks().catch(() => null)
  if (!jwks) {
    throw new Error('Could not verify sign-in token (signing keys unavailable).')
  }
  let verified: { uid: string; expiresAt: number }
  try {
    verified = verifyJwtWithJwks(idToken, jwks, projectId)
  } catch (err) {
    if ((err as Error).message === 'Unknown token signing key.') {
      jwksCache = null
      const refreshed = await fetchJwks().catch(() => null)
      if (!refreshed) {
        throw new Error('Could not verify sign-in token (signing keys unavailable).')
      }
      verified = verifyJwtWithJwks(idToken, refreshed, projectId)
    } else {
      throw err
    }
  }
  const expiresAt = Math.min(verified.expiresAt, Date.now() + TOKEN_CACHE_MAX_TTL_MS)
  if (tokenCache.size >= TOKEN_CACHE_MAX) {
    const oldest = tokenCache.keys().next().value
    if (oldest !== undefined) tokenCache.delete(oldest)
  }
  tokenCache.set(key, { uid: verified.uid, expiresAt })
  return verified.uid
}

// --- Service user: sign in via Identity Toolkit, cache the token ----------
let serviceToken: { token: string; expiresAt: number } | null = null
async function getServiceToken(apiKey: string, email: string, password: string): Promise<string> {
  if (serviceToken && serviceToken.expiresAt > Date.now()) return serviceToken.token
  const res = await fetchWithTimeout(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
    FETCH_TIMEOUT_MS,
  )
  if (!res.ok) {
    throw new Error(
      'Judge service sign-in failed. Set JUDGE_SERVICE_EMAIL / JUDGE_SERVICE_PASSWORD ' +
        'to a Firebase user with the admin role.',
    )
  }
  const data = (await res.json()) as { idToken?: string; expiresIn?: string }
  if (!data.idToken) throw new Error('Judge service sign-in returned no token.')
  const ttlMs = (Number(data.expiresIn) || 3600) * 1000
  serviceToken = { token: data.idToken, expiresAt: Date.now() + ttlMs - 120_000 }
  return data.idToken
}

// --- Firestore REST (service token) ----------------------------------------
type FirestoreValue = Record<string, unknown>
function decodeValue(value: FirestoreValue | undefined): unknown {
  if (!value) return null
  if ('stringValue' in value) return value.stringValue as string
  if ('integerValue' in value) return Number(value.integerValue)
  if ('doubleValue' in value) return Number(value.doubleValue)
  if ('booleanValue' in value) return value.booleanValue as boolean
  if ('timestampValue' in value) return value.timestampValue as string
  if ('arrayValue' in value) {
    const arr = (value.arrayValue as FirestoreValue).values as FirestoreValue[] | undefined
    return (arr ?? []).map(decodeValue)
  }
  if ('mapValue' in value) {
    const fields = (value.mapValue as FirestoreValue).fields as
      | Record<string, FirestoreValue>
      | undefined
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(fields ?? {})) out[k] = decodeValue(v)
    return out
  }
  if ('nullValue' in value) return null
  return null
}
function decodeDoc(doc: { fields?: Record<string, FirestoreValue> }): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(doc.fields ?? {})) out[k] = decodeValue(v)
  return out
}
function encodeValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'number') return { integerValue: String(Math.trunc(value)) }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (value instanceof Date) return { timestampValue: value.toISOString() }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(encodeValue) } }
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreValue> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      fields[k] = encodeValue(v)
    }
    return { mapValue: { fields } }
  }
  return { stringValue: String(value) }
}

function firestoreBase(projectId: string, databaseId = '(default)'): string {
  const dbId = databaseId || '(default)'
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents`
}

async function firestoreGet(
  projectId: string,
  token: string,
  path: string,
  databaseId = '(default)',
): Promise<Record<string, unknown>> {
  const res = await fetchWithTimeout(
    `${firestoreBase(projectId, databaseId)}/${path}`,
    { headers: { Authorization: `Bearer ${token}` } },
    FETCH_TIMEOUT_MS,
  )
  if (res.status === 404) throw Object.assign(new Error('Document not found.'), { status: 404 })
  if (!res.ok) throw Object.assign(new Error(`Firestore read failed (${res.status}).`), { status: res.status })
  return (await res.json()) as Record<string, unknown>
}

async function firestoreList(
  projectId: string,
  token: string,
  collectionPath: string,
  databaseId = '(default)',
): Promise<Array<Record<string, unknown>>> {
  const res = await fetchWithTimeout(
    `${firestoreBase(projectId, databaseId)}/${collectionPath}?pageSize=${MAX_TEST_CASES}`,
    { headers: { Authorization: `Bearer ${token}` } },
    FETCH_TIMEOUT_MS,
  )
  if (!res.ok) throw Object.assign(new Error(`Firestore read failed (${res.status}).`), { status: res.status })
  const data = (await res.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }
  return (data.documents ?? []).map(decodeDoc)
}

async function firestoreRunQuery(
  projectId: string,
  token: string,
  structuredQuery: Record<string, unknown>,
  databaseId = '(default)',
): Promise<Array<Record<string, unknown>>> {
  const res = await fetchWithTimeout(
    `${firestoreBase(projectId, databaseId)}:runQuery`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ structuredQuery }),
    },
    FETCH_TIMEOUT_MS,
  )
  if (!res.ok) throw Object.assign(new Error(`Firestore query failed (${res.status}).`), { status: res.status })
  const data = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, FirestoreValue> }
  }>
  return data
    .filter((r) => r.document)
    .map((r) => decodeDoc(r.document as { fields?: Record<string, FirestoreValue> }))
}

interface PatchPrecondition {
  updateTime?: string
  exists?: boolean
}

async function firestorePatchDocument(
  projectId: string,
  token: string,
  path: string,
  fields: Record<string, unknown>,
  databaseId = '(default)',
  precondition?: PatchPrecondition,
): Promise<void> {
  const params = new URLSearchParams()
  const bodyFields: Record<string, FirestoreValue> = {}
  for (const [key, value] of Object.entries(fields)) {
    params.append('updateMask.fieldPaths', key)
    bodyFields[key] = encodeValue(value)
  }
  if (precondition?.updateTime) {
    params.set('currentDocument.updateTime', precondition.updateTime)
  } else if (typeof precondition?.exists === 'boolean') {
    params.set('currentDocument.exists', precondition.exists ? 'true' : 'false')
  }
  const res = await fetchWithTimeout(
    `${firestoreBase(projectId, databaseId)}/${path}?${params.toString()}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: bodyFields }),
    },
    FETCH_TIMEOUT_MS,
  )
  if (!res.ok) {
    throw Object.assign(new Error(`Failed to update document (${res.status}).`), {
      status: res.status,
    })
  }
}

// --- Judge0 client (timeout + bounded transient retry) ----------------------
interface Judge0Result {
  token: string
  stdout?: string | null
  stderr?: string | null
  compile_output?: string | null
  status?: { id: number; description: string }
  time?: string | null
  memory?: number | null
}

export interface JudgeCaseResult {
  verdict: VerdictStatus
  timeMs: number | null
  memoryKb: number | null
  stdout: string
  stderr: string
  compileOutput: string
}

function isRetryableJudge0Status(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504
}

async function fetchJudge0WithRetry(
  url: string,
  init: RequestInit,
  actionLabel: string,
): Promise<Response> {
  let lastError: unknown = null
  for (let attempt = 0; attempt <= JUDGE0_MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, init, JUDGE0_HTTP_TIMEOUT_MS)
      if (res.ok) return res
      if (!isRetryableJudge0Status(res.status) || attempt === JUDGE0_MAX_RETRIES) {
        throw new Error(`${actionLabel} failed (${res.status}).`)
      }
      lastError = new Error(`${actionLabel} failed (${res.status}).`)
    } catch (err) {
      lastError = err
      if (attempt === JUDGE0_MAX_RETRIES) {
        throw err instanceof Error ? err : new Error(`${actionLabel} failed.`)
      }
    }
    await sleep(300 * (attempt + 1))
  }
  throw lastError instanceof Error ? lastError : new Error(`${actionLabel} failed.`)
}

export async function runOneCaseJudge0(
  baseUrl: string,
  apiKey: string | undefined,
  source: string,
  language: JudgeLanguage,
  tc: { input: string; output: string },
  timeLimitMs: number,
  memoryLimitMb: number,
): Promise<JudgeCaseResult> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers['X-Auth-Token'] = apiKey
  const create = await fetchJudge0WithRetry(
    `${baseUrl}/submissions?base64_encoded=true&wait=false`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source_code: b64encode(source),
        language_id: language.judge0Id,
        stdin: b64encode(tc.input),
        expected_output: b64encode(tc.output),
        cpu_time_limit: Math.max(0.1, timeLimitMs / 1000),
        memory_limit: memoryLimitMb * 1024,
      }),
    },
    'Judge0 submission',
  )
  const { token } = (await create.json()) as { token: string }
  let delay = 400
  const deadline = Date.now() + CASE_DEADLINE_MS
  for (;;) {
    const res = await fetchJudge0WithRetry(
      `${baseUrl}/submissions/${token}?base64_encoded=true&fields=stdout,stderr,compile_output,status,time,memory`,
      { headers },
      'Judge0 poll',
    )
    const data = (await res.json()) as Judge0Result
    const statusId = data.status?.id ?? 0
    if (statusId > 2) {
      const stdout = b64decode(data.stdout)
      const stderr = b64decode(data.stderr)
      const compileOutput = b64decode(data.compile_output)
      let verdict = judge0ToVerdict(statusId, data.status?.description ?? '', stderr)
      // Safety net: never report Accepted when the output does not match.
      if (verdict === 'accepted' && !outputsMatch(stdout, tc.output)) verdict = 'wrong-answer'
      // MLE heuristic: Judge0 has no MLE status id. A runtime error whose
      // process was killed by the OOM killer exactly at the memory limit
      // is a memory limit breach, not a generic crash.
      if (
        verdict === 'runtime-error' &&
        data.memory !== null &&
        data.memory !== undefined &&
        data.memory >= memoryLimitMb * 1024 &&
        /killed/i.test(stderr)
      ) {
        verdict = 'memory-limit-exceeded'
      }
      return {
        verdict,
        timeMs: data.time ? Math.round(parseFloat(data.time) * 1000) : null,
        memoryKb: data.memory ?? null,
        stdout,
        stderr,
        compileOutput,
      }
    }
    if (Date.now() > deadline) {
      return {
        verdict: 'time-limit-exceeded',
        timeMs: null,
        memoryKb: null,
        stdout: '',
        stderr: 'Judge0 polling timed out after 20s.',
        compileOutput: '',
      }
    }
    await sleep(delay)
    delay = Math.min(delay * 1.5, 2000)
  }
}

// --- Submission verification & claim helpers (exported for tests) ----------
export function validateSubmissionBinding(args: {
  submission: Record<string, unknown>
  uid: string
  problemId: string
  language: JudgeLanguage
  source: string
}): { status: number; error: string } | null {
  const { submission, uid, problemId, language, source } = args
  if (submission.userId !== uid) {
    return { status: 403, error: 'This submission belongs to a different user.' }
  }
  if (submission.problemId !== problemId) {
    return { status: 400, error: 'Submission does not belong to this problem.' }
  }
  if (submission.status !== 'pending') {
    return { status: 409, error: 'This submission has already been judged or is currently running.' }
  }
  if (typeof submission.code !== 'string' || submission.code !== source) {
    return { status: 409, error: 'Submitted source code does not match the saved submission.' }
  }
  const subKey =
    typeof submission.languageKey === 'string' && submission.languageKey.length > 0
      ? submission.languageKey
      : null
  const subName =
    typeof submission.language === 'string' && submission.language.length > 0
      ? submission.language
      : null
  const languageMatches = subKey
    ? subKey === language.key
    : subName !== null && (subName === language.name || subName === language.key)
  if (!languageMatches) {
    return { status: 409, error: 'Submitted language does not match the saved submission.' }
  }
  return null
}

// --- Dependency injection interface for testing ----------------------------
export interface JudgeHandlerDeps {
  now: () => number
  getConfig: () => {
    projectId: string
    apiKey: string
    databaseId: string
    judgeEmail: string
    judgePassword: string
    judge0Url: string
    judge0Key: string | undefined
  }
  verifyCallerToken: (idToken: string, projectId: string) => Promise<string>
  checkRateLimit: (
    projectId: string,
    serviceTokenValue: string,
    key: string,
    databaseId: string,
    nowMs: number,
  ) => Promise<boolean>
  getServiceToken: (apiKey: string, email: string, password: string) => Promise<string>
  firestoreGet: typeof firestoreGet
  firestoreList: typeof firestoreList
  firestorePatchDocument: typeof firestorePatchDocument
  runOneCase: typeof runOneCaseJudge0
  refreshContestStandings: typeof refreshContestStandings
}

function defaultDeps(): JudgeHandlerDeps {
  const appletConfig = loadAppletConfig()
  const resolved = resolveServerFirebaseConfig(process.env, appletConfig)
  return {
    now: () => Date.now(),
    getConfig: () => ({
      ...resolved,
      judgeEmail: process.env.JUDGE_SERVICE_EMAIL ?? '',
      judgePassword: process.env.JUDGE_SERVICE_PASSWORD ?? '',
      judge0Url: (process.env.JUDGE0_URL ?? 'https://ce.judge0.com').replace(/\/$/, ''),
      judge0Key: process.env.JUDGE0_API_KEY || undefined,
    }),
    verifyCallerToken: verifyIdToken,
    checkRateLimit: (projectId, serviceTokenValue, key, databaseId, nowMs) =>
      checkSharedRateLimit(projectId, serviceTokenValue, key, databaseId, nowMs, RATE_LIMIT),
    getServiceToken,
    firestoreGet,
    firestoreList,
    firestorePatchDocument,
    runOneCase: runOneCaseJudge0,
    refreshContestStandings,
  }
}

function callerIpFromReq(req: any): string {
  const xff = req?.headers?.['x-forwarded-for']
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim()
  }
  return String(req?.socket?.remoteAddress ?? 'unknown')
}

// --- Handler ---------------------------------------------------------------
export async function handleJudgeRequest(
  req: any,
  res: any,
  depsOverride?: Partial<JudgeHandlerDeps>,
): Promise<void> {
  const deps: JudgeHandlerDeps = { ...defaultDeps(), ...depsOverride }
  const startedAt = deps.now()
  const send = (status: number, body: Record<string, unknown>) => {
    res.status(status).json(body)
  }

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      send(405, { error: 'Method not allowed. Use POST /api/judge/run.' })
      return
    }

    if (checkMemoryRateLimit(`ip:${callerIpFromReq(req)}`, IP_BURST_LIMIT)) {
      send(429, { error: 'Too many requests from this address. Please slow down.' })
      return
    }

    let body = req.body ?? {}
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body)
      } catch {
        send(400, { error: 'Request body must be valid JSON.' })
        return
      }
    }
    const { problemId, languageKey, source, mode, submissionId, idToken, contestId } = body as Record<
      string,
      unknown
    >

    const { projectId, apiKey, databaseId, judgeEmail, judgePassword, judge0Url, judge0Key } =
      deps.getConfig()

    // --- Caller auth (never trust a client-supplied uid) ---
    if (typeof idToken !== 'string' || idToken.length === 0) {
      send(401, { error: 'Missing sign-in token.' })
      return
    }
    if (!projectId || !apiKey) {
      send(503, { error: 'Judge is not configured: missing Firebase project settings.' })
      return
    }
    let uid: string
    try {
      uid = await deps.verifyCallerToken(idToken, projectId)
    } catch (err) {
      send(401, { error: (err as Error).message })
      return
    }

    // --- Validation ---
    if (typeof problemId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(problemId)) {
      send(400, { error: 'A valid problemId is required.' })
      return
    }
    if (typeof languageKey !== 'string' || !getLanguage(languageKey)) {
      send(400, { error: `Unsupported language: ${String(languageKey ?? '')}.` })
      return
    }
    const language = getLanguage(languageKey) as JudgeLanguage
    if (typeof source !== 'string' || source.length === 0) {
      send(400, { error: 'Source code is required.' })
      return
    }
    if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) {
      send(400, { error: 'Source code exceeds the 64 KB limit.' })
      return
    }
    if (mode !== 'run' && mode !== 'submit') {
      send(400, { error: "mode must be 'run' or 'submit'." })
      return
    }
    if (mode === 'submit') {
      if (typeof submissionId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(submissionId)) {
        send(400, { error: 'Submit mode requires a valid submissionId.' })
        return
      }
    }
    if (
      typeof contestId === 'string' &&
      contestId.length > 0 &&
      !/^[A-Za-z0-9_-]{1,64}$/.test(contestId)
    ) {
      send(400, { error: 'A valid contestId is required.' })
      return
    }
    if (!judgeEmail || !judgePassword) {
      send(503, {
        error:
          'Judge service is not configured: JUDGE_SERVICE_EMAIL / JUDGE_SERVICE_PASSWORD are missing.',
      })
      return
    }

    // --- Sign in as service account (needed for rate limit + Firestore) ---
    let serviceTokenValue: string
    try {
      serviceTokenValue = await deps.getServiceToken(apiKey, judgeEmail, judgePassword)
    } catch (err) {
      send(502, { error: (err as Error).message })
      return
    }

    if (await deps.checkRateLimit(projectId, serviceTokenValue, `judge:${uid}`, databaseId, deps.now())) {
      send(429, { error: `Rate limit exceeded: max ${RATE_LIMIT} judge requests per minute.` })
      return
    }

    let problem: Record<string, unknown>
    try {
      const doc = await deps.firestoreGet(projectId, serviceTokenValue, `problems/${problemId}`, databaseId)
      problem = decodeDoc(doc as { fields?: Record<string, FirestoreValue> })
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 404) {
        send(404, { error: 'Problem not found.' })
        return
      }
      throw err
    }
    const timeLimitMs =
      typeof problem.timeLimitMs === 'number' && problem.timeLimitMs > 0
        ? problem.timeLimitMs
        : 2000
    const memoryLimitMb =
      typeof problem.memoryLimitMb === 'number' && problem.memoryLimitMb > 0
        ? problem.memoryLimitMb
        : 256
    const points = typeof problem.points === 'number' ? problem.points : 0
    const requestContestId =
      typeof contestId === 'string' && contestId ? contestId : null

    if (
      !requestContestId &&
      typeof problem.status === 'string' &&
      problem.status !== 'published'
    ) {
      send(403, { error: 'This problem is not published yet.' })
      return
    }

    // Submit mode: verify submission ownership, binding, replay status,
    // contest gates, and atomically claim pending -> judging (fail-closed)
    // BEFORE loading hidden test cases or executing code.
    let contestForStandings: { id: string; data: Record<string, unknown> } | null = null
    if (mode === 'submit') {
      let rawSubmissionDoc: Record<string, unknown>
      let submission: Record<string, unknown>
      try {
        rawSubmissionDoc = await deps.firestoreGet(
          projectId,
          serviceTokenValue,
          `submissions/${submissionId as string}`,
          databaseId,
        )
        submission = decodeDoc(rawSubmissionDoc as { fields?: Record<string, FirestoreValue> })
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status === 404) {
          send(404, { error: 'Submission not found.' })
          return
        }
        throw err
      }

      const bindingError = validateSubmissionBinding({
        submission,
        uid,
        problemId,
        language,
        source,
      })
      if (bindingError) {
        send(bindingError.status, { error: bindingError.error })
        return
      }

      const docContestId =
        typeof submission.contestId === 'string' && submission.contestId
          ? (submission.contestId as string)
          : null
      if (requestContestId && docContestId && requestContestId !== docContestId) {
        send(400, { error: 'Submission does not belong to this contest.' })
        return
      }
      const effectiveContestId = docContestId ?? requestContestId
      if (effectiveContestId) {
        let contestData: Record<string, unknown>
        try {
          const doc = await deps.firestoreGet(
            projectId,
            serviceTokenValue,
            `contests/${effectiveContestId}`,
            databaseId,
          )
          contestData = decodeDoc(doc as { fields?: Record<string, FirestoreValue> })
        } catch (err) {
          const status = (err as { status?: number }).status
          if (status === 404) {
            send(404, { error: 'Contest not found.' })
            return
          }
          throw err
        }
        const rawEntries = Array.isArray(contestData.contestProblems)
          ? (contestData.contestProblems as Array<Record<string, unknown>>)
          : []
        const contestProblemIds =
          rawEntries.length > 0
            ? rawEntries.map((e) => String(e.problemId ?? ''))
            : (Array.isArray(contestData.problemIds)
                ? (contestData.problemIds as unknown[])
                : []
              ).map((id) => String(id))
        const startMs =
          typeof contestData.startAt === 'string'
            ? Date.parse(contestData.startAt)
            : null
        const endMs =
          typeof contestData.endAt === 'string' ? Date.parse(contestData.endAt) : null
        let participantExists = false
        try {
          await deps.firestoreGet(
            projectId,
            serviceTokenValue,
            `contestParticipants/${effectiveContestId}_${uid}`,
            databaseId,
          )
          participantExists = true
        } catch (err) {
          const status = (err as { status?: number }).status
          if (status !== 404) throw err
        }
        const gate = validateContestSubmission({
          contest: {
            problemIds: contestProblemIds,
            startMs,
            endMs,
            lifecycle: typeof contestData.lifecycle === 'string' ? contestData.lifecycle : null,
          },
          problemId,
          participantExists,
          nowMs: deps.now(),
        })
        if (gate) {
          send(gate.status, { error: gate.error })
          return
        }
        contestForStandings = { id: effectiveContestId, data: contestData }
      }

      const updateTime =
        typeof rawSubmissionDoc.updateTime === 'string' ? rawSubmissionDoc.updateTime : undefined
      try {
        await deps.firestorePatchDocument(
          projectId,
          serviceTokenValue,
          `submissions/${encodeURIComponent(submissionId as string)}`,
          {
            status: 'judging',
            verdict: VERDICT_LABEL.judging,
          },
          databaseId,
          updateTime ? { updateTime } : undefined,
        )
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status === 400 || status === 409 || status === 412) {
          send(409, {
            error: 'This submission has already been claimed or is currently running.',
          })
          return
        }
        send(502, { error: 'Could not claim submission for judging.' })
        return
      }
    }

    let cases: Array<{ input: string; output: string }>
    if (mode === 'run') {
      const samples = problem.sampleTestCases
      if (!Array.isArray(samples) || samples.length === 0) {
        send(400, { error: 'This problem has no sample test cases to run against.' })
        return
      }
      cases = (samples as Array<Record<string, unknown>>)
        .slice(0, MAX_TEST_CASES)
        .map((s) => ({ input: String(s.input ?? ''), output: String(s.output ?? '') }))
    } else {
      const hidden = await deps.firestoreList(
        projectId,
        serviceTokenValue,
        `problems/${problemId}/hiddenTestCases`,
        databaseId,
      )
      if (hidden.length === 0) {
        await deps
          .firestorePatchDocument(
            projectId,
            serviceTokenValue,
            `submissions/${encodeURIComponent(submissionId as string)}`,
            {
              status: 'internal-error',
              verdict: VERDICT_LABEL['internal-error'],
              error: 'This problem has no hidden test cases configured.',
              judgedAt: new Date(deps.now()),
            },
            databaseId,
          )
          .catch(() => undefined)
        send(502, { error: 'This problem has no hidden test cases configured.' })
        return
      }
      cases = hidden.slice(0, MAX_TEST_CASES).map((h) => ({
        input: String(h.input ?? ''),
        output: String(h.output ?? ''),
      }))
    }

    // --- Execute cases on Judge0 (bounded concurrency after Case 0 CE gate) ---
    const orderedResults: Array<JudgeCaseResult | undefined> = new Array(cases.length)
    let judgeFailed: string | null = null

    if (cases.length > 0) {
      if (deps.now() - startedAt > HANDLER_BUDGET_MS) {
        judgeFailed = 'Judging stopped early: the 50s function budget was reached.'
      } else {
        try {
          const first = await deps.runOneCase(
            judge0Url,
            judge0Key,
            source,
            language,
            cases[0],
            timeLimitMs,
            memoryLimitMb,
          )
          orderedResults[0] = first
          if (first.verdict === 'compilation-error') {
            for (let j = 1; j < cases.length; j++) {
              orderedResults[j] = {
                verdict: 'compilation-error',
                timeMs: null,
                memoryKb: null,
                stdout: '',
                stderr: '',
                compileOutput: first.compileOutput,
              }
            }
          }
        } catch (err) {
          judgeFailed = sanitizeServiceError((err as Error).message || 'Judge0 request failed.')
        }
      }
    }

    if (!judgeFailed && cases.length > 1 && orderedResults[0]?.verdict !== 'compilation-error') {
      let nextIndex = 1
      const workers = Array.from(
        { length: Math.min(JUDGE0_CONCURRENCY, cases.length - 1) },
        async () => {
          for (;;) {
            if (judgeFailed) return
            const idx = nextIndex++
            if (idx >= cases.length) return
            if (deps.now() - startedAt > HANDLER_BUDGET_MS) {
              judgeFailed = 'Judging stopped early: the 50s function budget was reached.'
              return
            }
            try {
              orderedResults[idx] = await deps.runOneCase(
                judge0Url,
                judge0Key,
                source,
                language,
                cases[idx],
                timeLimitMs,
                memoryLimitMb,
              )
            } catch (err) {
              judgeFailed = sanitizeServiceError((err as Error).message || 'Judge0 request failed.')
              return
            }
          }
        },
      )
      await Promise.all(workers)
    }

    const caseResults = orderedResults.filter((r): r is JudgeCaseResult => r !== undefined)
    const maxTimeMs = caseResults.reduce<number | null>(
      (max, c) => (c.timeMs === null ? max : max === null ? c.timeMs : Math.max(max, c.timeMs)),
      null,
    )
    const maxMemoryKb = caseResults.reduce<number | null>(
      (max, c) =>
        c.memoryKb === null ? max : max === null ? c.memoryKb : Math.max(max, c.memoryKb),
      null,
    )
    const passedCases = caseResults.filter((c) => c.verdict === 'accepted').length

    if (judgeFailed || caseResults.length < cases.length) {
      const message = sanitizeServiceError(
        judgeFailed ?? 'Not all test cases could be judged before the deadline.',
      )
      if (mode === 'submit') {
        await deps
          .firestorePatchDocument(
            projectId,
            serviceTokenValue,
            `submissions/${encodeURIComponent(submissionId as string)}`,
            {
              status: 'internal-error',
              verdict: VERDICT_LABEL['internal-error'],
              timeMs: maxTimeMs ?? 0,
              memoryKb: maxMemoryKb ?? 0,
              passedCases: 0,
              totalCases: cases.length,
              score: 0,
              error: message,
              judgedAt: new Date(deps.now()),
            },
            databaseId,
          )
          .catch(() => undefined)
      }
      send(502, { error: `Judge service failed: ${message}` })
      return
    }

    // Aggregate with priority: CE > TLE > MLE > RE > WA > AC.
    const priority: VerdictStatus[] = [
      'compilation-error',
      'time-limit-exceeded',
      'memory-limit-exceeded',
      'runtime-error',
      'wrong-answer',
      'accepted',
    ]
    let verdict: VerdictStatus = 'accepted'
    for (const v of priority) {
      if (caseResults.some((c) => c.verdict === v)) {
        verdict = v
        break
      }
    }

    if (mode === 'run') {
      send(200, {
        mode: 'run',
        verdict,
        timeMs: maxTimeMs,
        memoryKb: maxMemoryKb,
        passedCases,
        totalCases: cases.length,
        cases: caseResults.map((c, index) => ({
          index,
          passed: c.verdict === 'accepted',
          verdict: c.verdict,
          stdout: c.stdout.slice(0, TRUNCATE_LEN),
          stderr: c.stderr.slice(0, TRUNCATE_LEN),
          compileOutput: c.compileOutput.slice(0, TRUNCATE_LEN),
          timeMs: c.timeMs,
          memoryKb: c.memoryKb,
        })),
      })
      return
    }

    // Submit mode: persist the verdict and return NO hidden test content or
    // user-controlled stdout/stderr/compileOutput from hidden-test runs.
    const score = verdict === 'accepted' ? points : 0
    await deps
      .firestorePatchDocument(
        projectId,
        serviceTokenValue,
        `submissions/${encodeURIComponent(submissionId as string)}`,
        {
          status: verdict,
          verdict: VERDICT_LABEL[verdict],
          timeMs: maxTimeMs ?? 0,
          memoryKb: maxMemoryKb ?? 0,
          passedCases,
          totalCases: cases.length,
          score,
          judgedAt: new Date(deps.now()),
        },
        databaseId,
      )
      .catch((err) => {
        throw new Error(`Judged as ${verdict} but failed to save the result: ${(err as Error).message}`)
      })

    if (contestForStandings) {
      await deps
        .refreshContestStandings(
          projectId,
          serviceTokenValue,
          contestForStandings.id,
          contestForStandings.data,
          databaseId,
        )
        .catch((err) => {
          console.error('Standings recompute failed:', (err as Error).message)
        })
    }
    send(
      200,
      buildSubmitPayload({
        submissionId: submissionId as string,
        verdict,
        timeMs: maxTimeMs,
        memoryKb: maxMemoryKb,
        passedCases,
        totalCases: cases.length,
        score,
        caseResults,
      }),
    )
  } catch (err) {
    const message = sanitizeServiceError((err as Error)?.message || 'Judge request failed.')
    try {
      send(502, { error: `Judge service failed: ${message}` })
    } catch {
      // Response already sent.
    }
  }
}

export default async function handler(req: any, res: any): Promise<void> {
  await handleJudgeRequest(req, res)
}

// --- Contest standings -----------------------------------------------------
export interface StandingsProblem {
  problemId: string
  letter: string
  points: number
}

export interface StandingsParticipant {
  userId: string
  displayName: string
}

export interface StandingsSubmission {
  userId: string
  problemId: string
  status: string
  createdAtMs: number
}

export interface StandingsConfig {
  type: 'icpc' | 'points'
  penaltyPerWrongMinutes: number
  compileErrorCountsAsPenalty: boolean
}

export interface StandingsCell {
  letter: string
  status: 'solved' | 'attempted' | 'unattempted'
  attempts: number
  wrongBeforeAc: number
  acMinutes: number | null
}

export interface StandingsRow {
  userId: string
  displayName: string
  solvedCount: number
  penaltyMinutes: number
  points: number
  lastAcceptedAt: number | null
  problems: Record<string, StandingsCell>
}

const PENALTY_ATTEMPT_STATUSES = new Set([
  'wrong-answer',
  'time-limit-exceeded',
  'memory-limit-exceeded',
  'runtime-error',
])
const ATTEMPT_STATUSES = new Set([
  ...PENALTY_ATTEMPT_STATUSES,
  'compilation-error',
])

export function buildStandingsRows(args: {
  problems: StandingsProblem[]
  participants: StandingsParticipant[]
  submissions: StandingsSubmission[]
  startMs: number
  endMs: number
  config: StandingsConfig
}): StandingsRow[] {
  const { problems, participants, submissions, startMs, endMs, config } = args
  const participantIds = new Set(participants.map((p) => p.userId))
  const pointsByProblem = new Map(problems.map((p) => [p.problemId, p.points]))
  const letterByProblem = new Map(problems.map((p) => [p.problemId, p.letter]))

  interface PerProblem {
    firstAcceptedMs: number | null
    attempts: number
    wrongBeforeAc: number
  }
  const perProblem = new Map<string, PerProblem>()
  const key = (userId: string, problemId: string) => `${userId}::${problemId}`

  const ordered = [...submissions]
    .filter(
      (s) =>
        participantIds.has(s.userId) &&
        pointsByProblem.has(s.problemId) &&
        s.createdAtMs >= startMs &&
        s.createdAtMs <= endMs,
    )
    .sort((a, b) => a.createdAtMs - b.createdAtMs)

  for (const submission of ordered) {
    const entry = perProblem.get(key(submission.userId, submission.problemId)) ?? {
      firstAcceptedMs: null,
      attempts: 0,
      wrongBeforeAc: 0,
    }
    if (entry.firstAcceptedMs !== null) continue
    if (submission.status === 'accepted') {
      entry.firstAcceptedMs = submission.createdAtMs
    } else if (ATTEMPT_STATUSES.has(submission.status)) {
      entry.attempts += 1
      const countsAsPenalty =
        submission.status === 'compilation-error'
          ? config.compileErrorCountsAsPenalty
          : PENALTY_ATTEMPT_STATUSES.has(submission.status)
      if (countsAsPenalty) entry.wrongBeforeAc += 1
    }
    perProblem.set(key(submission.userId, submission.problemId), entry)
  }

  const rows: StandingsRow[] = participants.map((participant) => {
    let solvedCount = 0
    let penaltyMinutes = 0
    let points = 0
    let lastAcceptedAt: number | null = null
    const cells: Record<string, StandingsCell> = {}
    for (const problem of problems) {
      const entry = perProblem.get(key(participant.userId, problem.problemId))
      const solved = entry?.firstAcceptedMs !== null && entry?.firstAcceptedMs !== undefined
      const acMinutes =
        solved && entry.firstAcceptedMs !== null
          ? Math.max(0, Math.floor((entry.firstAcceptedMs - startMs) / 60_000))
          : null
      if (solved) {
        solvedCount += 1
        points += problem.points
        penaltyMinutes += acMinutes + config.penaltyPerWrongMinutes * entry.wrongBeforeAc
        if (lastAcceptedAt === null || entry.firstAcceptedMs > lastAcceptedAt) {
          lastAcceptedAt = entry.firstAcceptedMs
        }
      }
      cells[problem.problemId] = {
        letter: letterByProblem.get(problem.problemId) ?? '?',
        status: solved ? 'solved' : entry && entry.attempts > 0 ? 'attempted' : 'unattempted',
        attempts: entry?.attempts ?? 0,
        wrongBeforeAc: entry?.wrongBeforeAc ?? 0,
        acMinutes,
      }
    }
    return {
      userId: participant.userId,
      displayName: participant.displayName,
      solvedCount,
      penaltyMinutes,
      points,
      lastAcceptedAt,
      problems: cells,
    }
  })

  rows.sort((a, b) => {
    if (config.type === 'icpc') {
      if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount
      if (a.penaltyMinutes !== b.penaltyMinutes) return a.penaltyMinutes - b.penaltyMinutes
    } else {
      if (b.points !== a.points) return b.points - a.points
    }
    if (a.lastAcceptedAt === null && b.lastAcceptedAt === null) {
      return a.displayName.localeCompare(b.displayName)
    }
    if (a.lastAcceptedAt === null) return 1
    if (b.lastAcceptedAt === null) return -1
    if (a.lastAcceptedAt !== b.lastAcceptedAt) return a.lastAcceptedAt - b.lastAcceptedAt
    return a.displayName.localeCompare(b.displayName)
  })
  return rows
}

export function validateContestSubmission(args: {
  contest: {
    problemIds: string[]
    startMs: number | null
    endMs: number | null
    lifecycle?: string | null
  } | null
  problemId: string
  participantExists: boolean
  nowMs: number
}): { status: number; error: string } | null {
  const { contest, problemId, participantExists, nowMs } = args
  if (!contest) return { status: 404, error: 'Contest not found.' }
  if (contest.lifecycle === 'draft' || contest.lifecycle === 'cancelled') {
    return { status: 403, error: 'This contest is not open for submissions.' }
  }
  if (!contest.problemIds.includes(problemId)) {
    return { status: 400, error: 'This problem is not part of the contest.' }
  }
  if (contest.startMs === null || contest.endMs === null) {
    return { status: 400, error: 'This contest has no schedule.' }
  }
  if (nowMs < contest.startMs) {
    return { status: 403, error: 'This contest has not started yet.' }
  }
  if (nowMs >= contest.endMs) {
    return { status: 410, error: 'This contest has ended — submissions are closed.' }
  }
  if (!participantExists) {
    return { status: 403, error: 'You are not registered for this contest.' }
  }
  return null
}

export async function refreshContestStandings(
  projectId: string,
  token: string,
  contestId: string,
  contest: Record<string, unknown>,
  databaseId = '(default)',
): Promise<void> {
  const rawEntries = Array.isArray(contest.contestProblems)
    ? (contest.contestProblems as Array<Record<string, unknown>>)
    : []
  const problems: StandingsProblem[] =
    rawEntries.length > 0
      ? rawEntries.map((e, index) => ({
          problemId: String(e.problemId ?? ''),
          letter: typeof e.letter === 'string' ? e.letter : String.fromCharCode(65 + index),
          points: typeof e.points === 'number' ? e.points : 0,
        }))
      : (Array.isArray(contest.problemIds) ? (contest.problemIds as unknown[]) : []).map(
          (id, index) => ({
            problemId: String(id),
            letter: String.fromCharCode(65 + index),
            points: 0,
          }),
        )
  const problemIds = problems.map((p) => p.problemId)
  const startMs =
    typeof contest.startAt === 'string' ? Date.parse(contest.startAt) : Number.NaN
  const endMs = typeof contest.endAt === 'string' ? Date.parse(contest.endAt) : Number.NaN
  const scoringRaw =
    contest.scoring && typeof contest.scoring === 'object'
      ? (contest.scoring as Record<string, unknown>)
      : {}
  const config: StandingsConfig = {
    type: scoringRaw.type === 'points' ? 'points' : 'icpc',
    penaltyPerWrongMinutes:
      typeof scoringRaw.penaltyPerWrongMinutes === 'number'
        ? scoringRaw.penaltyPerWrongMinutes
        : 20,
    compileErrorCountsAsPenalty: scoringRaw.compileErrorCountsAsPenalty === true,
  }

  const participantDocs = await firestoreRunQuery(
    projectId,
    token,
    {
      from: [{ collectionId: 'contestParticipants' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'contestId' },
          op: 'EQUAL',
          value: { stringValue: contestId },
        },
      },
    },
    databaseId,
  )
  const participants: StandingsParticipant[] = participantDocs.map((d) => ({
    userId: String(d.userId ?? ''),
    displayName: String(d.displayName ?? ''),
  }))

  const submissions: StandingsSubmission[] = []
  for (let i = 0; i < problemIds.length; i += 10) {
    const chunk = problemIds.slice(i, i + 10)
    const docs = await firestoreRunQuery(
      projectId,
      token,
      {
        from: [{ collectionId: 'submissions' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'problemId' },
            op: 'IN',
            value: { arrayValue: { values: chunk.map((id) => ({ stringValue: id })) } },
          },
        },
      },
      databaseId,
    )
    for (const d of docs) {
      const createdMs =
        typeof d.createdAt === 'string' ? Date.parse(d.createdAt) : Number.NaN
      submissions.push({
        userId: String(d.userId ?? ''),
        problemId: String(d.problemId ?? ''),
        status: String(d.status ?? ''),
        createdAtMs: createdMs,
      })
    }
  }

  const rows = buildStandingsRows({
    problems,
    participants,
    submissions,
    startMs,
    endMs,
    config,
  })
  await firestorePatchDocument(
    projectId,
    token,
    `contestStandings/${contestId}`,
    {
      contestId,
      scoringType: config.type,
      updatedAtMs: Date.now(),
      rows,
    },
    databaseId,
  )
}

/**
 * Build the submit-mode response payload. Per-case entries and top-level
 * fields carry ONLY pass/fail, verdict, time, memory, and score — NEVER
 * stdout, stderr, compileOutput, expected output, or hidden inputs.
 */
export function buildSubmitPayload(args: {
  submissionId: string
  verdict: VerdictStatus
  timeMs: number | null
  memoryKb: number | null
  passedCases: number
  totalCases: number
  score: number
  caseResults: JudgeCaseResult[]
}): Record<string, unknown> {
  return {
    mode: 'submit',
    submissionId: args.submissionId,
    verdict: args.verdict,
    timeMs: args.timeMs,
    memoryKb: args.memoryKb,
    passedCases: args.passedCases,
    totalCases: args.totalCases,
    score: args.score,
    cases: args.caseResults.map((c, index) => ({
      index,
      passed: c.verdict === 'accepted',
      verdict: c.verdict,
      timeMs: c.timeMs,
      memoryKb: c.memoryKb,
    })),
  }
}
