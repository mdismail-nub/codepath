// CodePath — Vercel serverless function: POST /api/contests/join.
//
// SELF-CONTAINED BY DESIGN (do not import from ../../src or anywhere outside api/).
//
// Enforces private-contest access codes & passwords server-side:
//   * Verifies the caller's Firebase ID token OFFLINE via Google JWKS.
//   * Fetches contests/{contestId} and admin-only contestSecrets/{contestId}
//     using the service account token (falling back to legacy contest hashes
//     only when contestSecrets has not been populated yet).
//   * Validates lifecycle === 'published', contest end time, and registration
//     deadline against server time.
//   * Compares SHA-256 hashes in constant time (timingSafeEqual).
//   * Creates contestParticipants/{contestId}_{uid} atomically (with
//     currentDocument.exists=false precondition) and stores NO email.

import { createHash, createPublicKey, createVerify, timingSafeEqual } from 'node:crypto'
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
    // Ignore malformed or unreadable config file.
  }
  cachedAppletConfig = {}
  return cachedAppletConfig
}

function isUsableValue(val: unknown): val is string {
  if (typeof val !== 'string') return false
  const trimmed = val.trim()
  return trimmed.length > 0 && !trimmed.includes('YOUR_') && trimmed !== 'remixed-project-id'
}

export function resolveJoinFirebaseConfig(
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

const FETCH_TIMEOUT_MS = 10_000
const RATE_LIMIT = 15
const RATE_WINDOW_MS = 60_000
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

function verifyJwtWithJwks(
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
  const publicKey = createPublicKey({ key, format: 'jwk' })
  const signature = b64urlDecode(parts[2])
  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${parts[0]}.${parts[1]}`)
  if (!verifier.verify(publicKey, signature)) throw new Error('Invalid sign-in token.')
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Sign-in token was issued by a different project.')
  }
  const aud = payload.aud
  if (!(aud === projectId || (Array.isArray(aud) && aud.includes(projectId)))) {
    throw new Error('Sign-in token was issued for a different project.')
  }
  const exp = typeof payload.exp === 'number' ? payload.exp : NaN
  if (Number.isNaN(exp) || exp * 1000 <= Date.now()) {
    throw new Error('Sign-in token has expired.')
  }
  const uid = typeof payload.sub === 'string' ? payload.sub : ''
  if (!uid) throw new Error('Sign-in token has no user id.')
  return { uid, expiresAt: exp * 1000 }
}

async function verifyIdToken(idToken: string, projectId: string): Promise<string> {
  const jwks = await fetchJwks().catch(() => null)
  if (!jwks) throw new Error('Could not verify sign-in token (signing keys unavailable).')
  try {
    return verifyJwtWithJwks(idToken, jwks, projectId).uid
  } catch (err) {
    if ((err as Error).message === 'Unknown token signing key.') {
      jwksCache = null
      const refreshed = await fetchJwks().catch(() => null)
      if (!refreshed) throw new Error('Could not verify sign-in token (signing keys unavailable).')
      return verifyJwtWithJwks(idToken, refreshed, projectId).uid
    }
    throw err
  }
}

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
  )
  if (!res.ok) {
    throw new Error('Contest service sign-in failed.')
  }
  const data = (await res.json()) as { idToken?: string; expiresIn?: string }
  if (!data.idToken) throw new Error('Contest service sign-in returned no token.')
  const ttlMs = (Number(data.expiresIn) || 3600) * 1000
  serviceToken = { token: data.idToken, expiresAt: Date.now() + ttlMs - 120_000 }
  return data.idToken
}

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
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } }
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
  const res = await fetchWithTimeout(`${firestoreBase(projectId, databaseId)}/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (res.status === 404) throw Object.assign(new Error('Document not found.'), { status: 404 })
  if (!res.ok) throw Object.assign(new Error(`Firestore read failed (${res.status}).`), { status: res.status })
  return (await res.json()) as Record<string, unknown>
}

async function firestoreCreateDocument(
  projectId: string,
  token: string,
  path: string,
  fields: Record<string, unknown>,
  databaseId = '(default)',
): Promise<void> {
  const params = new URLSearchParams()
  const bodyFields: Record<string, FirestoreValue> = {}
  for (const [key, value] of Object.entries(fields)) {
    params.append('updateMask.fieldPaths', key)
    bodyFields[key] = encodeValue(value)
  }
  params.set('currentDocument.exists', 'false')
  const res = await fetchWithTimeout(
    `${firestoreBase(projectId, databaseId)}/${path}?${params.toString()}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: bodyFields }),
    },
  )
  if (!res.ok) {
    throw Object.assign(new Error(`Failed to create document (${res.status}).`), {
      status: res.status,
    })
  }
}

const rateMap = new Map<string, number[]>()
function isRateLimited(key: string, nowMs: number): boolean {
  const hits = (rateMap.get(key) ?? []).filter((t) => nowMs - t < RATE_WINDOW_MS)
  if (hits.length >= RATE_LIMIT) {
    rateMap.set(key, hits)
    return true
  }
  hits.push(nowMs)
  rateMap.set(key, hits)
  return false
}

export function sha256HexSync(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function timingSafeHexEquals(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase()
  const normB = b.trim().toLowerCase()
  if (normA.length === 0 || normA.length !== normB.length) return false
  return timingSafeEqual(Buffer.from(normA, 'utf8'), Buffer.from(normB, 'utf8'))
}

export function verifyContestCredential(args: {
  expectedCodeHash: string | null
  expectedPasswordHash: string | null
  accessCode: string
  password: string
}): { ok: boolean; error?: string } {
  const { expectedCodeHash, expectedPasswordHash, accessCode, password } = args
  if (!expectedCodeHash && !expectedPasswordHash) {
    return { ok: true }
  }
  const codeOk =
    Boolean(expectedCodeHash) &&
    accessCode.trim().length > 0 &&
    timingSafeHexEquals(sha256HexSync(accessCode.trim().toUpperCase()), expectedCodeHash as string)
  const passwordOk =
    Boolean(expectedPasswordHash) &&
    password.length > 0 &&
    timingSafeHexEquals(sha256HexSync(password), expectedPasswordHash as string)

  if (codeOk || passwordOk) return { ok: true }
  if (expectedCodeHash && expectedPasswordHash) {
    return { ok: false, error: 'That access code or password did not work for this contest.' }
  }
  if (expectedCodeHash) {
    return { ok: false, error: 'That access code did not work for this contest.' }
  }
  return { ok: false, error: 'That contest password did not work for this contest.' }
}

export interface ContestJoinDeps {
  now: () => number
  getConfig: () => {
    projectId: string
    apiKey: string
    databaseId: string
    serviceEmail: string
    servicePassword: string
  }
  verifyCallerToken: (idToken: string, projectId: string) => Promise<string>
  isRateLimited: (key: string, nowMs: number) => boolean
  getServiceToken: (apiKey: string, email: string, password: string) => Promise<string>
  firestoreGet: typeof firestoreGet
  firestoreCreateDocument: typeof firestoreCreateDocument
}

function defaultDeps(): ContestJoinDeps {
  const resolved = resolveJoinFirebaseConfig(process.env, loadAppletConfig())
  return {
    now: () => Date.now(),
    getConfig: () => ({
      ...resolved,
      serviceEmail: process.env.JUDGE_SERVICE_EMAIL ?? '',
      servicePassword: process.env.JUDGE_SERVICE_PASSWORD ?? '',
    }),
    verifyCallerToken: verifyIdToken,
    isRateLimited,
    getServiceToken,
    firestoreGet,
    firestoreCreateDocument,
  }
}

export async function handleContestJoinRequest(
  req: any,
  res: any,
  depsOverride?: Partial<ContestJoinDeps>,
): Promise<void> {
  const deps: ContestJoinDeps = { ...defaultDeps(), ...depsOverride }
  const send = (status: number, body: Record<string, unknown>) => {
    res.status(status).json(body)
  }

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      send(405, { error: 'Method not allowed. Use POST /api/contests/join.' })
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

    const { contestId, accessCode, password, idToken } = body as Record<string, unknown>
    const { projectId, apiKey, databaseId, serviceEmail, servicePassword } = deps.getConfig()

    if (typeof idToken !== 'string' || idToken.length === 0) {
      send(401, { error: 'You must be signed in to join a contest.' })
      return
    }
    if (!projectId || !apiKey) {
      send(503, { error: 'Contest service is not configured: missing Firebase settings.' })
      return
    }

    let uid: string
    try {
      uid = await deps.verifyCallerToken(idToken, projectId)
    } catch (err) {
      send(401, { error: (err as Error).message })
      return
    }

    const nowMs = deps.now()
    if (deps.isRateLimited(`join:${uid}:${String(contestId ?? '')}`, nowMs)) {
      send(429, { error: 'Too many join attempts. Please wait a minute and try again.' })
      return
    }

    if (typeof contestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(contestId)) {
      send(400, { error: 'A valid contestId is required.' })
      return
    }
    if (!serviceEmail || !servicePassword) {
      send(503, { error: 'Contest join service is not configured: missing service credentials.' })
      return
    }

    let serviceTokenValue: string
    try {
      serviceTokenValue = await deps.getServiceToken(apiKey, serviceEmail, servicePassword)
    } catch (err) {
      send(502, { error: (err as Error).message })
      return
    }

    let contestData: Record<string, unknown>
    try {
      const doc = await deps.firestoreGet(
        projectId,
        serviceTokenValue,
        `contests/${contestId}`,
        databaseId,
      )
      contestData = decodeDoc(doc as { fields?: Record<string, FirestoreValue> })
    } catch (err) {
      if ((err as { status?: number }).status === 404) {
        send(404, { error: 'Contest not found.' })
        return
      }
      throw err
    }

    const lifecycle = typeof contestData.lifecycle === 'string' ? contestData.lifecycle : 'published'
    if (lifecycle !== 'published') {
      send(403, { error: 'This contest is not open for registration.' })
      return
    }

    const endMs = typeof contestData.endAt === 'string' ? Date.parse(contestData.endAt) : Number.NaN
    if (!Number.isFinite(endMs) || nowMs >= endMs) {
      send(410, { error: 'This contest has ended.' })
      return
    }

    const deadlineMs =
      typeof contestData.registrationDeadline === 'string'
        ? Date.parse(contestData.registrationDeadline)
        : Number.NaN
    if (Number.isFinite(deadlineMs) && nowMs > deadlineMs) {
      send(403, { error: 'Registration for this contest has closed.' })
      return
    }

    const participantDocId = `${contestId}_${uid}`
    const participantPath = `contestParticipants/${participantDocId}`

    try {
      const existing = await deps.firestoreGet(
        projectId,
        serviceTokenValue,
        participantPath,
        databaseId,
      )
      const existingData = decodeDoc(existing as { fields?: Record<string, FirestoreValue> })
      send(200, {
        joined: true,
        alreadyJoined: true,
        contestId,
        displayName: String(existingData.displayName ?? 'Coder'),
      })
      return
    } catch (err) {
      if ((err as { status?: number }).status !== 404) throw err
    }

    // Read private contest hashes from admin-only contestSecrets/{contestId},
    // falling back to legacy contest fields only if contestSecrets is absent.
    let secretData: Record<string, unknown> = {}
    try {
      const secretDoc = await deps.firestoreGet(
        projectId,
        serviceTokenValue,
        `contestSecrets/${contestId}`,
        databaseId,
      )
      secretData = decodeDoc(secretDoc as { fields?: Record<string, FirestoreValue> })
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status !== 404 && status !== 403) throw err
    }

    const expectedCodeHash =
      typeof secretData.accessCodeHash === 'string' && secretData.accessCodeHash
        ? secretData.accessCodeHash
        : typeof contestData.accessCodeHash === 'string' && contestData.accessCodeHash
          ? contestData.accessCodeHash
          : null
    const expectedPasswordHash =
      typeof secretData.passwordHash === 'string' && secretData.passwordHash
        ? secretData.passwordHash
        : typeof contestData.passwordHash === 'string' && contestData.passwordHash
          ? contestData.passwordHash
          : null

    const visibility = typeof contestData.visibility === 'string' ? contestData.visibility : 'public'
    if (visibility === 'private' || expectedCodeHash || expectedPasswordHash) {
      const checkResult = verifyContestCredential({
        expectedCodeHash,
        expectedPasswordHash,
        accessCode: typeof accessCode === 'string' ? accessCode : '',
        password: typeof password === 'string' ? password : '',
      })
      if (!checkResult.ok) {
        send(403, { error: checkResult.error ?? 'Access denied for this private contest.' })
        return
      }
    }

    let displayName = 'Coder'
    try {
      const userDoc = await deps.firestoreGet(projectId, serviceTokenValue, `users/${uid}`, databaseId)
      const userData = decodeDoc(userDoc as { fields?: Record<string, FirestoreValue> })
      if (typeof userData.displayName === 'string' && userData.displayName.trim()) {
        displayName = userData.displayName.trim().slice(0, 120)
      }
    } catch {
      // Fall back to 'Coder' if profile doc read fails.
    }

    try {
      await deps.firestoreCreateDocument(
        projectId,
        serviceTokenValue,
        participantPath,
        {
          contestId,
          userId: uid,
          displayName,
          joinedAt: new Date(nowMs),
        },
        databaseId,
      )
    } catch (err) {
      const status = (err as { status?: number }).status
      if (status === 400 || status === 409 || status === 412) {
        send(200, {
          joined: true,
          alreadyJoined: true,
          contestId,
          displayName,
        })
        return
      }
      throw err
    }

    send(200, {
      joined: true,
      alreadyJoined: false,
      contestId,
      displayName,
      joinedAtMs: nowMs,
    })
  } catch (err) {
    const message = (err as Error)?.message || 'Could not join this contest.'
    send(502, { error: message })
  }
}

export default async function handler(req: any, res: any): Promise<void> {
  await handleContestJoinRequest(req, res)
}
