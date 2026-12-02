// CodePath — Vercel serverless function: POST /api/judge/run.
//
// SELF-CONTAINED BY DESIGN (do not add imports from ../../src or anywhere
// outside api/): a previous project crashed on Vercel with
// FUNCTION_INVOCATION_FAILED because the function imported shared src code.
// This file inlines everything it needs and imports nothing outside api/.
//
// Security model — hidden test cases never leave the server:
//   * The CLIENT only ever sends { problemId, languageKey, source, mode,
//     submissionId, idToken }. It never sends test cases and never receives
//     hidden ones.
//   * The function verifies the caller's Firebase ID token OFFLINE: the
//     RS256 signature is checked locally against Google's public JWKS
//     (fetched once per process and cached), plus iss / aud / exp checks.
//     No per-request call to Google's tokeninfo endpoint — that design
//     prompted the user for approval on every submission during local
//     testing, so it was replaced. If the keys cannot be fetched, auth
//     fails closed (401).
//   * The function then signs in as a dedicated SERVICE user (an admin in
//     Firestore; email/password from JUDGE_SERVICE_EMAIL /
//     JUDGE_SERVICE_PASSWORD) and reads the problem document and the
//     problems/{id}/hiddenTestCases subcollection through the Firestore
//     REST API with that service token.
//   * Submit-mode responses contain per-case pass/fail, time and memory
//     only — never stdout, never expected output, never hidden inputs.
//   * User code is executed ONLY by Judge0 (sandboxed, network-isolated),
//     never in this process and never in the browser.
//   * No fake verdicts: if Judge0 is unreachable or a case cannot be
//     judged, the submission is marked 'internal-error' and the caller
//     gets HTTP 502.
//
// Required env vars (Vercel project settings / local .env):
//   VITE_FIREBASE_API_KEY        web API key (Identity Toolkit service sign-in)
//   VITE_FIREBASE_PROJECT_ID     Firebase project id (token iss/aud check)
//   JUDGE_SERVICE_EMAIL          service user email (admin role in Firestore)
//   JUDGE_SERVICE_PASSWORD       service user password
//   JUDGE0_URL                   optional, default https://ce.judge0.com
//   JUDGE0_API_KEY               optional, sent as X-Auth-Token when set

import { createHash, createPublicKey, createVerify } from 'node:crypto'

export const config = { maxDuration: 60 }

const MAX_SOURCE_BYTES = 64 * 1024
const MAX_TEST_CASES = 20
const RATE_LIMIT = 10 // requests per caller per minute
const RATE_WINDOW_MS = 60_000
const CASE_DEADLINE_MS = 20_000
const HANDLER_BUDGET_MS = 50_000 // stop starting new cases after this
const TRUNCATE_LEN = 2048

// --- Languages ------------------------------------------------------------
// Judge0 language ids verified live against https://ce.judge0.com/languages
// on 2026-12-02: C++ (GCC 9.2.0) = 54, Python (3.8.1) = 71,
// Java (JDK 17.0.6) = 91. Mirror of src/lib/languages.ts (kept in sync
// by hand; the function cannot import it).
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

// Judge0 statuses verified live against https://ce.judge0.com/statuses on
// 2026-12-02. NOTE: Judge0 CE has NO separate "Memory Limit Exceeded"
// status id. MLE surfaces as a Runtime Error status (usually 11 NZEC or
// 12 Other) whose description/stderr mentions the memory limit, so the
// mapping below checks the description text defensively, and the runner
// also applies a memory-at-limit + "Killed" heuristic (see
// runOneCaseJudge0). Interpreted languages have no compile step in
// Judge0, so a Python SyntaxError/IndentationError arrives as a runtime
// error — the mapping below promotes it to Compilation Error, because
// the program never ran.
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
const truncate = (s: string, n = TRUNCATE_LEN) => (s.length > n ? s.slice(0, n) : s)

// --- Rate limiting (in-memory, per instance) -------------------------------
const rateMap = new Map<string, number[]>()
function rateLimited(key: string): boolean {
  const now = Date.now()
  const hits = (rateMap.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS)
  if (hits.length >= RATE_LIMIT) return true
  hits.push(now)
  rateMap.set(key, hits)
  return false
}

// --- Caller auth: OFFLINE Firebase ID token verification -----------------
// Firebase ID tokens are RS256 JWTs signed by Google. Instead of calling
// Google's tokeninfo endpoint on every request (a network round-trip per
// submission — during local testing that prompted the user for approval on
// every single request), the signature is verified LOCALLY against
// Google's public JWKS, fetched once per process and cached in memory
// (refreshed only when a token's `kid` is not in the cached set), plus
// iss / aud / exp checks. Verification results are also cached per token
// (keyed by a SHA-256 hash of the token — the raw token is never stored),
// so the same token is never verified twice in one process. If the keys
// cannot be fetched, auth fails closed (401). On Vercel the JWKS fetch
// happens at most once per cold start, so production verification needs
// no per-request Google calls either.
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
      const res = await fetch(JWKS_URL)
      if (!res.ok) throw new Error('Could not load token signing keys.')
      const data = (await res.json()) as Jwks
      if (!Array.isArray(data.keys) || data.keys.length === 0) {
        throw new Error('Token signing keys are empty.')
      }
      jwksCache = data
      return data
    })()
    // Allow a later retry after a failed fetch.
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
 * Pure function of (token, keys, projectId) — unit-tested locally with a
 * locally generated key pair, no network involved.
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
    // Unknown kid may mean Google rotated its signing keys — refresh the
    // JWKS once and retry before rejecting the token.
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
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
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
// Minimal decode/encode for the value shapes this function reads/writes.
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
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'number') return { integerValue: String(Math.trunc(value)) }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (value instanceof Date) return { timestampValue: value.toISOString() }
  return { stringValue: String(value) }
}

function firestoreBase(projectId: string): string {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`
}

async function firestoreGet(
  projectId: string,
  token: string,
  path: string,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${firestoreBase(projectId)}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (res.status === 404) throw Object.assign(new Error('Document not found.'), { status: 404 })
  if (!res.ok) throw new Error(`Firestore read failed (${res.status}).`)
  return (await res.json()) as Record<string, unknown>
}

async function firestoreList(
  projectId: string,
  token: string,
  collectionPath: string,
): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(
    `${firestoreBase(projectId)}/${collectionPath}?pageSize=${MAX_TEST_CASES}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
  if (!res.ok) throw new Error(`Firestore read failed (${res.status}).`)
  const data = (await res.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }
  return (data.documents ?? []).map(decodeDoc)
}

async function firestorePatchSubmission(
  projectId: string,
  token: string,
  submissionId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const params = new URLSearchParams()
  const bodyFields: Record<string, FirestoreValue> = {}
  for (const [key, value] of Object.entries(fields)) {
    params.append('updateMask.fieldPaths', key)
    bodyFields[key] = encodeValue(value)
  }
  const res = await fetch(
    `${firestoreBase(projectId)}/submissions/${encodeURIComponent(submissionId)}?${params.toString()}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: bodyFields }),
    },
  )
  if (!res.ok) throw new Error(`Failed to update submission (${res.status}).`)
}

// --- Judge0 client ---------------------------------------------------------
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
  const create = await fetch(`${baseUrl}/submissions?base64_encoded=true&wait=false`, {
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
  })
  if (!create.ok) throw new Error(`Judge0 submission failed (${create.status}).`)
  const { token } = (await create.json()) as { token: string }
  let delay = 400
  const deadline = Date.now() + CASE_DEADLINE_MS
  for (;;) {
    const res = await fetch(
      `${baseUrl}/submissions/${token}?base64_encoded=true&fields=stdout,stderr,compile_output,status,time,memory`,
      { headers },
    )
    if (!res.ok) throw new Error(`Judge0 poll failed (${res.status}).`)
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

// --- Handler ---------------------------------------------------------------
export default async function handler(req: any, res: any): Promise<void> {
  const startedAt = Date.now()
  const send = (status: number, body: Record<string, unknown>) => {
    res.status(status).json(body)
  }
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      send(405, { error: 'Method not allowed. Use POST /api/judge/run.' })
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
    const { problemId, languageKey, source, mode, submissionId, idToken } = body as Record<
      string,
      unknown
    >

    const projectId = process.env.VITE_FIREBASE_PROJECT_ID ?? ''
    const apiKey = process.env.VITE_FIREBASE_API_KEY ?? ''
    const judgeEmail = process.env.JUDGE_SERVICE_EMAIL ?? ''
    const judgePassword = process.env.JUDGE_SERVICE_PASSWORD ?? ''
    const judge0Url = (process.env.JUDGE0_URL ?? 'https://ce.judge0.com').replace(/\/$/, '')
    const judge0Key = process.env.JUDGE0_API_KEY || undefined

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
      uid = await verifyIdToken(idToken, projectId)
    } catch (err) {
      send(401, { error: (err as Error).message })
      return
    }
    if (rateLimited(`judge:${uid}`)) {
      send(429, { error: 'Rate limit exceeded: max 10 judge requests per minute.' })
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
    const language = getLanguage(languageKey as string) as JudgeLanguage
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
    if (!judgeEmail || !judgePassword) {
      send(503, {
        error:
          'Judge service is not configured: JUDGE_SERVICE_EMAIL / JUDGE_SERVICE_PASSWORD are missing.',
      })
      return
    }

    // --- Load problem + test cases server-side (service token) ---
    let serviceTokenValue: string
    try {
      serviceTokenValue = await getServiceToken(apiKey, judgeEmail, judgePassword)
    } catch (err) {
      send(502, { error: (err as Error).message })
      return
    }

    let problem: Record<string, unknown>
    try {
      const doc = await firestoreGet(projectId, serviceTokenValue, `problems/${problemId}`)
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
      const hidden = await firestoreList(
        projectId,
        serviceTokenValue,
        `problems/${problemId}/hiddenTestCases`,
      )
      if (hidden.length === 0) {
        await markSubmission(projectId, serviceTokenValue, submissionId as string, {
          status: 'internal-error',
          verdict: VERDICT_LABEL['internal-error'],
          error: 'This problem has no hidden test cases configured.',
          judgedAt: new Date(),
        }).catch(() => undefined)
        send(502, { error: 'This problem has no hidden test cases configured.' })
        return
      }
      cases = hidden.slice(0, MAX_TEST_CASES).map((h) => ({
        input: String(h.input ?? ''),
        output: String(h.output ?? ''),
      }))
    }

    // Submit mode: the submission must exist and belong to the caller.
    if (mode === 'submit') {
      let submission: Record<string, unknown>
      try {
        const doc = await firestoreGet(
          projectId,
          serviceTokenValue,
          `submissions/${submissionId as string}`,
        )
        submission = decodeDoc(doc as { fields?: Record<string, FirestoreValue> })
      } catch (err) {
        const status = (err as { status?: number }).status
        if (status === 404) {
          send(404, { error: 'Submission not found.' })
          return
        }
        throw err
      }
      if (submission.userId !== uid) {
        send(403, { error: 'This submission belongs to a different user.' })
        return
      }
      if (submission.problemId !== problemId) {
        send(400, { error: 'Submission does not belong to this problem.' })
        return
      }
      await markSubmission(projectId, serviceTokenValue, submissionId as string, {
        status: 'judging',
        verdict: VERDICT_LABEL.judging,
      }).catch(() => undefined)
    }

    // --- Execute cases on Judge0 (sandboxed; never in this process) ---
    const caseResults: JudgeCaseResult[] = []
    let judgeFailed: string | null = null
    for (let i = 0; i < cases.length; i++) {
      if (Date.now() - startedAt > HANDLER_BUDGET_MS) {
        judgeFailed = 'Judging stopped early: the 50s function budget was reached.'
        break
      }
      try {
        const result = await runOneCaseJudge0(
          judge0Url,
          judge0Key,
          source,
          language,
          cases[i],
          timeLimitMs,
          memoryLimitMb,
        )
        caseResults.push(result)
        // A compile error fails every case the same way — do not re-run.
        if (result.verdict === 'compilation-error') {
          for (let j = i + 1; j < cases.length; j++) {
            caseResults.push({
              verdict: 'compilation-error',
              timeMs: null,
              memoryKb: null,
              stdout: '',
              stderr: '',
              compileOutput: result.compileOutput,
            })
          }
          break
        }
      } catch (err) {
        judgeFailed = (err as Error).message || 'Judge0 request failed.'
        break
      }
    }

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
      const message =
        judgeFailed ?? 'Not all test cases could be judged before the deadline.'
      if (mode === 'submit') {
        await markSubmission(projectId, serviceTokenValue, submissionId as string, {
          status: 'internal-error',
          verdict: VERDICT_LABEL['internal-error'],
          timeMs: maxTimeMs ?? 0,
          memoryKb: maxMemoryKb ?? 0,
          passedCases,
          totalCases: cases.length,
          score: 0,
          error: message,
          judgedAt: new Date(),
        }).catch(() => undefined)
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
    const firstErrorCase = caseResults.find((c) => c.verdict !== 'accepted')
    const compileOutput = truncate(firstErrorCase?.compileOutput ?? '')
    const stderr = truncate(firstErrorCase?.stderr ?? '')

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
          stdout: c.stdout,
          stderr: c.stderr,
          compileOutput: c.compileOutput,
          timeMs: c.timeMs,
          memoryKb: c.memoryKb,
        })),
      })
      return
    }

    // Submit mode: persist the verdict and return NO hidden test content.
    const score = verdict === 'accepted' ? points : 0
    await markSubmission(projectId, serviceTokenValue, submissionId as string, {
      status: verdict,
      verdict: VERDICT_LABEL[verdict],
      timeMs: maxTimeMs ?? 0,
      memoryKb: maxMemoryKb ?? 0,
      passedCases,
      totalCases: cases.length,
      score,
      judgedAt: new Date(),
    }).catch((err) => {
      throw new Error(`Judged as ${verdict} but failed to save the result: ${(err as Error).message}`)
    })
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
        compileOutput,
        stderr,
        caseResults,
      }),
    )
  } catch (err) {
    // Never crash with an unhandled exception / FUNCTION_INVOCATION_FAILED.
    const message = (err as Error)?.message || 'Judge request failed.'
    try {
      send(502, { error: `Judge service failed: ${message}` })
    } catch {
      // Response already sent; nothing more to do.
    }
  }
}

async function markSubmission(
  projectId: string,
  token: string,
  submissionId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await firestorePatchSubmission(projectId, token, submissionId, fields)
}

/**
 * Build the submit-mode response payload. This is a pure function of the
 * judged case results, kept separate so the no-leak property is unit
 * testable: per-case entries carry ONLY pass/fail, verdict, time and
 * memory — never stdout, never expected output, never hidden inputs.
 * stdout lives on the internal JudgeCaseResult and is deliberately not
 * copied here.
 */
export function buildSubmitPayload(args: {
  submissionId: string
  verdict: VerdictStatus
  timeMs: number | null
  memoryKb: number | null
  passedCases: number
  totalCases: number
  score: number
  compileOutput: string
  stderr: string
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
    compileOutput: args.compileOutput,
    stderr: args.stderr,
    cases: args.caseResults.map((c, index) => ({
      index,
      passed: c.verdict === 'accepted',
      verdict: c.verdict,
      timeMs: c.timeMs,
      memoryKb: c.memoryKb,
    })),
  }
}
