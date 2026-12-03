/**
 * CodePath idempotent forward-only contest migration script.
 *
 * Usage:
 *   node --env-file=.env scripts/migrate-contests.mjs --dry-run   (default)
 *   node --env-file=.env scripts/migrate-contests.mjs --apply
 *
 * What it does (without deleting any contests or registrations):
 *   1. Records before/after counts of `contests` and `contestSecrets`.
 *   2. Backfills missing `lifecycle` ('published'), `visibility` ('public'),
 *      and `contestProblems` (when only legacy `problemIds` exists).
 *   3. Moves legacy `accessCodeHash` / `passwordHash` fields from
 *      `contests/{contestId}` into admin-only `contestSecrets/{contestId}`,
 *      sets `requiresAccessCode` / `requiresPassword` booleans on
 *      `contests/{contestId}`, and nulls the public hash fields on
 *      `contests/{contestId}` AFTER verifying `contestSecrets` is saved.
 *
 * Rollback notes:
 *   - All existing `accessCodeHash` / `passwordHash` values are preserved inside
 *     `contestSecrets/{contestId}` and never discarded.
 *   - If an older client release needs legacy fields restored before rules are
 *     updated, copy `accessCodeHash` / `passwordHash` back from
 *     `contestSecrets/{contestId}` onto `contests/{contestId}`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initializeApp } from 'firebase/app'
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth'
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore'

const applyMode = process.argv.includes('--apply')
const dryRun = !applyMode

const appletConfigPath = resolve(process.cwd(), 'firebase-applet-config.json')
const appletConfig = existsSync(appletConfigPath)
  ? JSON.parse(readFileSync(appletConfigPath, 'utf8'))
  : {}

const pickUsable = (val) => {
  if (typeof val === 'string' && val.trim() && !val.includes('YOUR_') && val !== 'remixed-project-id') {
    return val.trim()
  }
  return ''
}

const envProjectId = pickUsable(process.env.VITE_FIREBASE_PROJECT_ID)
const bundledProjectId = pickUsable(appletConfig.projectId)
const allowBundledFallback = !envProjectId || envProjectId === bundledProjectId
const pickConfig = (envVal, cfgVal) => {
  const fromEnv = pickUsable(envVal)
  if (fromEnv) return fromEnv
  return allowBundledFallback ? pickUsable(cfgVal) : ''
}

const firebaseConfig = {
  apiKey: pickConfig(process.env.VITE_FIREBASE_API_KEY, appletConfig.apiKey),
  authDomain: pickConfig(process.env.VITE_FIREBASE_AUTH_DOMAIN, appletConfig.authDomain),
  projectId: envProjectId || (allowBundledFallback ? bundledProjectId : ''),
  storageBucket: pickConfig(process.env.VITE_FIREBASE_STORAGE_BUCKET, appletConfig.storageBucket),
  messagingSenderId: pickConfig(
    process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appletConfig.messagingSenderId,
  ),
  appId: pickConfig(process.env.VITE_FIREBASE_APP_ID, appletConfig.appId),
}

const missing = Object.entries(firebaseConfig)
  .filter(([, value]) => !value)
  .map(([key]) => key)
if (missing.length > 0) {
  console.error(`Missing Firebase configuration fields: ${missing.join(', ')}`)
  process.exit(1)
}

const rawDatabaseId = pickConfig(process.env.VITE_FIREBASE_DATABASE_ID, appletConfig.firestoreDatabaseId)
const databaseId = rawDatabaseId && rawDatabaseId !== '(default)' ? rawDatabaseId : ''
const app = initializeApp(firebaseConfig)
const db = databaseId ? getFirestore(app, databaseId) : getFirestore(app)
const auth = getAuth(app)

const adminEmail = process.env.SEED_ADMIN_EMAIL || process.env.JUDGE_SERVICE_EMAIL || ''
const adminPassword = process.env.SEED_ADMIN_PASSWORD || process.env.JUDGE_SERVICE_PASSWORD || ''
if (!adminEmail || !adminPassword) {
  console.error('Missing SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD (or JUDGE_SERVICE_EMAIL/PASSWORD).')
  process.exit(1)
}

function letterForIndex(index) {
  let n = index
  let letter = ''
  do {
    letter = String.fromCharCode(65 + (n % 26)) + letter
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return letter
}

await signInWithEmailAndPassword(auth, adminEmail, adminPassword)
console.log(`Mode: ${dryRun ? 'DRY-RUN (no writes)' : 'APPLY'}`)
console.log(`Target: projectId=${firebaseConfig.projectId}, databaseId=${databaseId || '(default)'}`)

const contestsSnap = await getDocs(collection(db, 'contests'))
let secretsCountBefore = 0
const existingSecrets = new Map()
try {
  const secretsSnap = await getDocs(collection(db, 'contestSecrets'))
  secretsCountBefore = secretsSnap.size
  for (const s of secretsSnap.docs) {
    existingSecrets.set(s.id, s.data())
  }
} catch {
  console.warn('Note: contestSecrets collection could not be listed; checking per contest.')
}

console.log(`Before counts: contests=${contestsSnap.size}, contestSecrets=${secretsCountBefore}`)

let secretsToWrite = 0
let contestsToPatch = 0
let migratedCount = 0

for (const docSnap of contestsSnap.docs) {
  const data = docSnap.data()
  const existingSecret = existingSecrets.get(docSnap.id) ?? {}
  const legacyCodeHash = typeof data.accessCodeHash === 'string' && data.accessCodeHash ? data.accessCodeHash : null
  const legacyPasswordHash = typeof data.passwordHash === 'string' && data.passwordHash ? data.passwordHash : null
  const secretCodeHash =
    typeof existingSecret.accessCodeHash === 'string' && existingSecret.accessCodeHash
      ? existingSecret.accessCodeHash
      : legacyCodeHash
  const secretPasswordHash =
    typeof existingSecret.passwordHash === 'string' && existingSecret.passwordHash
      ? existingSecret.passwordHash
      : legacyPasswordHash

  const secretPatch = {}
  if (secretCodeHash && existingSecret.accessCodeHash !== secretCodeHash) {
    secretPatch.accessCodeHash = secretCodeHash
  }
  if (secretPasswordHash && existingSecret.passwordHash !== secretPasswordHash) {
    secretPatch.passwordHash = secretPasswordHash
  }

  const contestPatch = {}
  if (!data.lifecycle) contestPatch.lifecycle = 'published'
  if (!data.visibility) contestPatch.visibility = 'public'

  const hasContestProblems = Array.isArray(data.contestProblems) && data.contestProblems.length > 0
  if (!hasContestProblems && Array.isArray(data.problemIds) && data.problemIds.length > 0) {
    contestPatch.contestProblems = data.problemIds.map((pid, idx) => ({
      problemId: String(pid),
      letter: letterForIndex(idx),
      points: 100,
      order: idx,
      availableAt: null,
    }))
  }

  const wantsCodeFlag = Boolean(secretCodeHash || data.requiresAccessCode)
  const wantsPasswordFlag = Boolean(secretPasswordHash || data.requiresPassword)
  if (data.requiresAccessCode !== wantsCodeFlag) {
    contestPatch.requiresAccessCode = wantsCodeFlag
  }
  if (data.requiresPassword !== wantsPasswordFlag) {
    contestPatch.requiresPassword = wantsPasswordFlag
  }
  if (legacyCodeHash) contestPatch.accessCodeHash = null
  if (legacyPasswordHash) contestPatch.passwordHash = null

  const needsSecretWrite = Object.keys(secretPatch).length > 0
  const needsContestPatch = Object.keys(contestPatch).length > 0
  if (!needsSecretWrite && !needsContestPatch) continue

  if (needsSecretWrite) secretsToWrite += 1
  if (needsContestPatch) contestsToPatch += 1

  console.log(
    `  Contest ${docSnap.id} (${String(data.title ?? 'untitled')}): secretWrite=${needsSecretWrite} contestPatch=${Object.keys(contestPatch).join(',') || 'none'}`,
  )

  if (applyMode) {
    if (needsSecretWrite) {
      await setDoc(
        doc(db, 'contestSecrets', docSnap.id),
        { ...secretPatch, updatedAt: serverTimestamp() },
        { merge: true },
      )
      const verified = await getDoc(doc(db, 'contestSecrets', docSnap.id))
      if (!verified.exists()) {
        throw new Error(`Verification failed: contestSecrets/${docSnap.id} did not persist.`)
      }
    }
    if (needsContestPatch) {
      await updateDoc(doc(db, 'contests', docSnap.id), contestPatch)
    }
    migratedCount += 1
  }
}

if (dryRun) {
  console.log(
    `Dry-run complete. Planned: secretWrites=${secretsToWrite}, contestPatches=${contestsToPatch}. Re-run with --apply to execute.`,
  )
} else {
  const afterContests = await getDocs(collection(db, 'contests'))
  const afterSecrets = await getDocs(collection(db, 'contestSecrets'))
  console.log(
    `Migration applied (${migratedCount} contest(s) updated). After counts: contests=${afterContests.size}, contestSecrets=${afterSecrets.size}`,
  )
}
