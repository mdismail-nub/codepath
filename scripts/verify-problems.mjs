/**
 * Live problem-management verification for CodePath (dev-only, run manually).
 *
 * Runs against the real Firebase project as BOTH the admin (SEED_ADMIN_*
 * from .env) and a throwaway participant:
 *
 * Admin flow:
 *   1. Create a draft problem with 2 sample + 2 hidden test cases
 *   2. Publish it, edit it (title + points), unpublish it, delete it
 *   3. Verify the document, samples, and hidden cases at each step
 * Participant flow (throwaway user, deleted afterwards):
 *   4. Attempt to create a problem — must be rejected (permission-denied)
 *   5. Attempt to read a hidden test case document — must be rejected
 *   6. Attempt to read the draft/unpublished problem — must be rejected
 *   7. Read the published problem + its samples — must succeed
 *   8. Library query (status == "published") must exclude drafts and
 *      include the problem once published
 *
 * Cleanup: deletes the test problem, its hidden cases, the participant's
 * profile document (as admin), and the participant Auth user.
 *
 * IMPORTANT: the checks that depend on the new rules (hidden cases,
 * draft visibility) only pass once the updated firestore.rules have been
 * published. If they have not, the script says so explicitly.
 *
 * Usage: node --env-file=.env scripts/verify-problems.mjs
 * Requires the Firebase env vars + SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD.
 */

import { initializeApp } from 'firebase/app'
import {
  createUserWithEmailAndPassword,
  getAuth,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore'

const required = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'SEED_ADMIN_EMAIL',
  'SEED_ADMIN_PASSWORD',
]
const missing = required.filter((key) => !process.env[key])
if (missing.length > 0) {
  console.error(`Missing environment variables: ${missing.join(', ')}`)
  process.exit(1)
}

const app = initializeApp({
  apiKey: process.env.VITE_FIREBASE_API_KEY,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.VITE_FIREBASE_APP_ID,
})
const auth = getAuth(app)
const rawDatabaseId = process.env.VITE_FIREBASE_DATABASE_ID?.trim() ?? ''
const databaseId = rawDatabaseId && rawDatabaseId !== '(default)' ? rawDatabaseId : ''
const db = databaseId ? getFirestore(app, databaseId) : getFirestore(app)
const apiKey = process.env.VITE_FIREBASE_API_KEY

const tag = Math.random().toString(36).slice(2, 10)
const testCode = `CP-TEST-${tag}`.toUpperCase()
const participantEmail = `codepath-test-${tag}@example.com`
const participantPassword = `Test-${Math.random().toString(36).slice(2, 12)}!`

const results = []
function record(step, ok, detail = '') {
  results.push({ step, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ` — ${detail}` : ''}`)
}

function isPermissionDenied(error) {
  return error?.code === 'permission-denied'
}

async function deleteAuthUserViaRest(idToken) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    },
  )
  if (!res.ok) throw new Error(`accounts:delete HTTP ${res.status}: ${await res.text()}`)
}

async function signInAsAdmin() {
  await signInWithEmailAndPassword(auth, process.env.SEED_ADMIN_EMAIL, process.env.SEED_ADMIN_PASSWORD)
}

let problemId = null
let hiddenIds = []
let participantUid = null
let participantIdToken = null
let rulesWarningShown = false

function warnRulesNotPublished() {
  if (rulesWarningShown) return
  rulesWarningShown = true
  console.log(
    '\n⚠  NOTE: an admin-only write was rejected with permission-denied. ' +
      'The updated firestore.rules have probably NOT been published yet — ' +
      'publish them (Firebase console → Firestore → Rules) and re-run.\n',
  )
}

try {
  // --- Admin: create a draft problem with samples + hidden cases ----------
  await signInAsAdmin()
  const problemRef = await addDoc(collection(db, 'problems'), {
    title: `Verify Problem ${tag}`,
    slug: `verify-problem-${tag}`,
    problemCode: testCode,
    difficulty: 'Medium',
    tags: ['verification'],
    description: 'Temporary problem created by scripts/verify-problems.mjs.',
    inputFormat: 'One integer.',
    outputFormat: 'The same integer.',
    constraints: '0 <= n <= 10.',
    sampleTestCases: [
      { input: '1', output: '1', explanation: 'Echo.' },
      { input: '2', output: '2', explanation: 'Echo again.' },
    ],
    sampleTestCaseCount: 2,
    hiddenTestCaseCount: 2,
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 50,
    status: 'draft',
    acceptanceRate: 0,
    totalSubmissions: 0,
    isDemo: false,
    createdBy: auth.currentUser.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  problemId = problemRef.id
  record('admin: create draft problem', true, `id=${problemId} code=${testCode}`)

  try {
    const hiddenRef = collection(db, 'problems', problemId, 'hiddenTestCases')
    for (const hidden of [
      { input: '3', output: '3' },
      { input: '4', output: '4' },
    ]) {
      const ref = await addDoc(hiddenRef, hidden)
      hiddenIds.push(ref.id)
    }
    record('admin: create 2 hidden test cases', true)
  } catch (error) {
    warnRulesNotPublished()
    record('admin: create 2 hidden test cases', false, error.code ?? error.message)
  }

  // --- Participant: register + profile ------------------------------------
  await signOut(auth)
  const credential = await createUserWithEmailAndPassword(auth, participantEmail, participantPassword)
  participantUid = credential.user.uid
  participantIdToken = await credential.user.getIdToken()
  await setDoc(doc(db, 'users', participantUid), {
    email: participantEmail,
    displayName: 'CodePath Test User',
    role: 'participant',
    bio: '',
    createdAt: serverTimestamp(),
  })
  record('participant: register + profile (role participant)', true, `uid=${participantUid}`)

  // --- Participant: must NOT create a problem ------------------------------
  try {
    await addDoc(collection(db, 'problems'), {
      title: 'Participant Problem',
      slug: `participant-problem-${tag}`,
      problemCode: `CP-PART-${tag}`.toUpperCase(),
      difficulty: 'Easy',
      tags: [],
      description: 'Should be rejected.',
      status: 'draft',
      createdAt: serverTimestamp(),
    })
    record('participant: create problem rejected', false, 'write unexpectedly succeeded')
  } catch (error) {
    record(
      'participant: create problem rejected',
      isPermissionDenied(error),
      isPermissionDenied(error) ? 'permission-denied as expected' : error.code,
    )
  }

  // --- Participant: must NOT read hidden test cases ------------------------
  if (hiddenIds.length > 0) {
    try {
      await getDoc(doc(db, 'problems', problemId, 'hiddenTestCases', hiddenIds[0]))
      record('participant: hidden test case read rejected', false, 'read unexpectedly succeeded')
    } catch (error) {
      record(
        'participant: hidden test case read rejected',
        isPermissionDenied(error),
        isPermissionDenied(error) ? 'permission-denied as expected' : error.code,
      )
    }
  } else {
    record('participant: hidden test case read rejected', false, 'no hidden cases exist to read (admin write failed)')
  }

  // --- Participant: must NOT read the draft problem ------------------------
  try {
    await getDoc(doc(db, 'problems', problemId))
    record('participant: draft problem read rejected', false, 'read unexpectedly succeeded')
  } catch (error) {
    record(
      'participant: draft problem read rejected',
      isPermissionDenied(error),
      isPermissionDenied(error) ? 'permission-denied as expected' : error.code,
    )
  }

  // --- Participant: library query must exclude the draft -------------------
  const libraryBefore = await getDocs(
    query(collection(db, 'problems'), where('status', '==', 'published')),
  )
  record(
    'participant: library query excludes draft',
    !libraryBefore.docs.some((d) => d.id === problemId),
    `${libraryBefore.size} published problems returned`,
  )

  // --- Admin: publish ------------------------------------------------------
  await signOut(auth)
  await signInAsAdmin()
  await updateDoc(doc(db, 'problems', problemId), { status: 'published', updatedAt: serverTimestamp() })
  const published = (await getDoc(doc(db, 'problems', problemId))).data()
  record('admin: publish problem', published?.status === 'published')

  // --- Participant: can read the published problem + samples ---------------
  await signOut(auth)
  await signInWithEmailAndPassword(auth, participantEmail, participantPassword)
  const readBack = await getDoc(doc(db, 'problems', problemId))
  const readable =
    readBack.exists() &&
    readBack.data().status === 'published' &&
    Array.isArray(readBack.data().sampleTestCases) &&
    readBack.data().sampleTestCases.length === 2 &&
    readBack.data().sampleTestCases[0].explanation === 'Echo.'
  record('participant: read published problem + samples', readable)

  const libraryAfter = await getDocs(
    query(collection(db, 'problems'), where('status', '==', 'published')),
  )
  record(
    'participant: library query includes published problem',
    libraryAfter.docs.some((d) => d.id === problemId),
  )

  // --- Admin: edit ---------------------------------------------------------
  await signOut(auth)
  await signInAsAdmin()
  await updateDoc(doc(db, 'problems', problemId), {
    title: `Verify Problem ${tag} (edited)`,
    points: 75,
    updatedAt: serverTimestamp(),
  })
  const edited = (await getDoc(doc(db, 'problems', problemId))).data()
  record(
    'admin: edit problem (title + points)',
    edited?.title === `Verify Problem ${tag} (edited)` && edited?.points === 75,
  )

  // --- Admin: unpublish, participant read must fail again ------------------
  await updateDoc(doc(db, 'problems', problemId), { status: 'unpublished', updatedAt: serverTimestamp() })
  const unpublished = (await getDoc(doc(db, 'problems', problemId))).data()
  record('admin: unpublish problem', unpublished?.status === 'unpublished')
  await signOut(auth)
  await signInWithEmailAndPassword(auth, participantEmail, participantPassword)
  try {
    await getDoc(doc(db, 'problems', problemId))
    record('participant: unpublished problem read rejected', false, 'read unexpectedly succeeded')
  } catch (error) {
    record(
      'participant: unpublished problem read rejected',
      isPermissionDenied(error),
      isPermissionDenied(error) ? 'permission-denied as expected' : error.code,
    )
  }

  // --- Admin: delete problem + hidden cases --------------------------------
  await signOut(auth)
  await signInAsAdmin()
  let hiddenListed = false
  let hiddenRemaining = -1
  try {
    const hiddenBeforeDelete = await getDocs(collection(db, 'problems', problemId, 'hiddenTestCases'))
    hiddenListed = true
    await Promise.all(hiddenBeforeDelete.docs.map((d) => deleteDoc(d.ref)))
    const hiddenAfterDelete = await getDocs(collection(db, 'problems', problemId, 'hiddenTestCases'))
    hiddenRemaining = hiddenAfterDelete.size
  } catch (error) {
    warnRulesNotPublished()
    console.log(`  (could not list hidden cases: ${error.code ?? error.message})`)
  }
  await deleteDoc(doc(db, 'problems', problemId))
  const afterDelete = await getDoc(doc(db, 'problems', problemId))
  record('admin: delete problem document', !afterDelete.exists())
  record(
    'admin: delete hidden test cases',
    hiddenListed && hiddenRemaining === 0,
    hiddenListed
      ? `hidden cases remaining: ${hiddenRemaining}`
      : 'could not list hidden cases (rules not published?)',
  )
  problemId = null
} catch (error) {
  console.error('Unexpected error:', error)
  record('script completed without unexpected errors', false, error.code ?? error.message)
} finally {
  // --- Cleanup -------------------------------------------------------------
  try {
    if (participantUid) {
      await signInAsAdmin()
      await deleteDoc(doc(db, 'users', participantUid)).catch(() => {})
      console.log('CLEANUP  participant profile doc deleted (as admin)')
    }
  } catch {
    console.log('CLEANUP  participant profile doc NOT deleted — remove it from the console if it exists')
  }
  try {
    if (problemId) {
      await signInAsAdmin()
      try {
        const hidden = await getDocs(collection(db, 'problems', problemId, 'hiddenTestCases'))
        await Promise.all(hidden.docs.map((d) => deleteDoc(d.ref)))
      } catch {
        // Hidden-case listing needs the new rules; the problem doc can still go.
      }
      await deleteDoc(doc(db, 'problems', problemId))
      console.log('CLEANUP  leftover test problem deleted')
    }
  } catch {
    console.log('CLEANUP  leftover test problem NOT deleted — remove it from the console')
  }
  try {
    if (participantIdToken) {
      await deleteAuthUserViaRest(participantIdToken)
      console.log('CLEANUP  test Auth user deleted')
    }
  } catch {
    console.log('CLEANUP  test Auth user NOT deleted')
  }
}

const passed = results.filter((r) => r.ok).length
console.log(`\n${passed}/${results.length} checks passed`)
if (rulesWarningShown) {
  console.log('Some checks failed because the updated firestore.rules are not published yet.')
  console.log('Publish them, then re-run: npm run verify-problems')
}
process.exit(passed === results.length ? 0 : 1)
