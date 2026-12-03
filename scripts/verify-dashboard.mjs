/**
 * CodePath dashboard regression check (BUG: dashboard showed
 * "Could not load your dashboard" for every signed-in user).
 *
 * Root cause: fetchUserSubmissions combined where(userId) with
 * orderBy(createdAt), which needs a composite index that did not exist —
 * the query threw and Promise.all in the dashboard rejected everything.
 * The fix sorts client-side; this script runs the exact queries the
 * dashboard and landing pages now make, as the admin and as a throwaway
 * participant, plus the landing page's signed-out public queries.
 *
 * Usage: npm run verify-dashboard (reads .env; cleans up the throwaway user).
 */
import { initializeApp } from 'firebase/app'
import {
  getAuth,
  createUserWithEmailAndPassword,
  deleteUser,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth'
import {
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  where,
} from 'firebase/firestore'
import { getFirestore } from 'firebase/firestore'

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
const missing = required.filter((k) => !process.env[k])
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

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed++
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// --- Dashboard queries, exactly as the app now runs them ---------------
async function dashboardQueries(uid, label) {
  try {
    const statsSnap = await getDocs(
      query(collection(db, 'submissions'), where('userId', '==', uid)),
    )
    check(`${label}: user stats query (where userId)`, true, `${statsSnap.size} submissions`)
  } catch (e) {
    check(`${label}: user stats query (where userId)`, false, e.code ?? e.message)
  }

  try {
    // Client-side sort, no orderBy — the regression under test.
    const snap = await getDocs(
      query(collection(db, 'submissions'), where('userId', '==', uid)),
    )
    const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    rows.sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0))
    check(`${label}: recent submissions query (where + client sort)`, true, `${rows.slice(0, 5).length} shown`)
  } catch (e) {
    check(`${label}: recent submissions query (where + client sort)`, false, e.code ?? e.message)
  }

  try {
    const snap = await getDocs(
      query(
        collection(db, 'contests'),
        where('lifecycle', '==', 'published'),
        where('visibility', '==', 'public'),
      ),
    )
    check(`${label}: public contests query`, true, `${snap.size} contests`)
  } catch (e) {
    check(`${label}: public contests query`, false, e.code ?? e.message)
  }

  try {
    const snap = await getDocs(
      query(collection(db, 'problems'), where('status', '==', 'published')),
    )
    check(`${label}: published problems query`, true, `${snap.size} problems`)
  } catch (e) {
    check(`${label}: published problems query`, false, e.code ?? e.message)
  }
}

// --- Landing page queries, signed out ------------------------------------
async function landingQueries() {
  try {
    const snap = await getCountFromServer(
      query(collection(db, 'problems'), where('status', '==', 'published')),
    )
    check('visitor: published problem count', true, `${snap.data().count}`)
  } catch (e) {
    check('visitor: published problem count', false, e.code ?? e.message)
  }
  try {
    const snap = await getCountFromServer(
      query(
        collection(db, 'contests'),
        where('lifecycle', '==', 'published'),
        where('visibility', '==', 'public'),
      ),
    )
    check('visitor: public contest count', true, `${snap.data().count}`)
  } catch (e) {
    check('visitor: public contest count', false, e.code ?? e.message)
  }
  try {
    await getCountFromServer(collection(db, 'users'))
    check('visitor: user count is denied (expected)', false, 'should have been denied')
  } catch (e) {
    check(
      'visitor: user count is denied (expected)',
      e.code === 'permission-denied',
      e.code ?? e.message,
    )
  }
}

async function main() {
  await landingQueries()

  await signInWithEmailAndPassword(auth, process.env.SEED_ADMIN_EMAIL, process.env.SEED_ADMIN_PASSWORD)
  await dashboardQueries(auth.currentUser.uid, 'admin')

  const suffix = Math.random().toString(36).slice(2, 10)
  const email = `codepath-dash-${suffix}@example.com`
  const cred = await createUserWithEmailAndPassword(auth, email, `Dash-${suffix}!`)
  const uid = cred.user.uid
  await setDoc(doc(db, 'users', uid), {
    email,
    displayName: 'Dashboard Test User',
    role: 'participant',
    createdAt: new Date(),
  })
  await dashboardQueries(uid, 'participant')

  // Cleanup: profile doc must be deleted as admin (participants cannot
  // delete their own profile doc under the rules).
  await signInWithEmailAndPassword(auth, process.env.SEED_ADMIN_EMAIL, process.env.SEED_ADMIN_PASSWORD)
  try {
    await deleteDoc(doc(db, 'users', uid))
    console.log('CLEANUP  participant profile doc deleted (as admin)')
  } catch (e) {
    console.log(`CLEANUP  profile doc NOT deleted (${e.code}) — remove it from the console if it exists`)
  }
  await signInWithEmailAndPassword(auth, email, `Dash-${suffix}!`)
  await deleteUser(auth.currentUser)
  console.log('CLEANUP  test Auth user deleted')
  await signOut(auth)

  console.log(`\n${passed}/${passed + failed} checks passed`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('Verification failed:', error)
  process.exit(1)
})
