/**
 * Live auth verification for CodePath (dev-only, run manually).
 *
 * Exercises the same calls the app makes:
 *   1. Register a throwaway test user (createUserWithEmailAndPassword)
 *   2. Create the users/{uid} profile doc with role "participant"
 *      (exactly what AuthContext.signUp does)
 *   3. Read the profile back and confirm role === "participant"
 *   4. Attempt an admin-only write (create a problem) — must be rejected
 *   5. Sign out, sign back in (login check), sign out again (logout check)
 *   6. Clean up: delete the test Auth user via the Identity Toolkit REST
 *      API, and delete the profile doc if the rules permit it
 *
 * Usage: node --env-file=.env scripts/verify-auth.mjs
 * Requires the Firebase env vars in .env (same set as the seed script).
 */

import { initializeApp } from 'firebase/app'
import {
  createUserWithEmailAndPassword,
  deleteUser,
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
  getFirestore,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore'

const required = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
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
const email = `codepath-test-${tag}@example.com`
const password = `Test-${Math.random().toString(36).slice(2, 12)}!`

let uid = null
const results = []

function record(step, ok, detail = '') {
  results.push({ step, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ` — ${detail}` : ''}`)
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

try {
  // 1. Register
  const credential = await createUserWithEmailAndPassword(auth, email, password)
  uid = credential.user.uid
  record('register: createUserWithEmailAndPassword', true, `uid=${uid}`)

  // 2. Create profile doc exactly like AuthContext.signUp does
  try {
    await setDoc(doc(db, 'users', uid), {
      email,
      displayName: 'CodePath Test User',
      role: 'participant',
      bio: '',
      createdAt: serverTimestamp(),
    })
    record('register: create users/{uid} with role participant', true)
  } catch (err) {
    record('register: create users/{uid} with role participant', false, err.code ?? err.message)
  }

  // 3. Read profile back, confirm role
  try {
    const snap = await getDoc(doc(db, 'users', uid))
    if (snap.exists() && snap.data().role === 'participant') {
      record('profile: role is "participant"', true)
    } else if (!snap.exists()) {
      record('profile: role is "participant"', false, 'profile doc does not exist (read denied or not created)')
    } else {
      record('profile: role is "participant"', false, `role=${snap.data().role}`)
    }
  } catch (err) {
    record('profile: role is "participant"', false, err.code ?? err.message)
  }

  // 4. Admin-only write must be rejected for a participant
  try {
    await addDoc(collection(db, 'problems'), {
      title: 'SHOULD NOT EXIST',
      slug: 'should-not-exist',
      difficulty: 'Easy',
      tags: [],
      description: 'Forbidden write probe',
      timeLimitMs: 1000,
      memoryLimitMb: 256,
      acceptanceRate: 0,
      totalSubmissions: 0,
      isDemo: false,
      createdAt: serverTimestamp(),
    })
    record('security: participant cannot create a problem', false, 'write unexpectedly SUCCEEDED')
  } catch (err) {
    if (err.code === 'permission-denied') {
      record('security: participant cannot create a problem', true, 'permission-denied as expected')
    } else {
      record('security: participant cannot create a problem', false, err.code ?? err.message)
    }
  }

  // 5. Log out, log back in, log out again
  await signOut(auth)
  record('logout: signOut', auth.currentUser === null)
  await signInWithEmailAndPassword(auth, email, password)
  record('login: signInWithEmailAndPassword', auth.currentUser?.uid === uid)
  await signOut(auth)
  record('logout: signOut (2nd)', auth.currentUser === null)
} catch (err) {
  record('registration flow', false, err.code ?? err.message)
  console.error(err)
} finally {
  // 6. Cleanup
  if (uid) {
    try {
      const credential = await signInWithEmailAndPassword(auth, email, password)
      const idToken = await credential.user.getIdToken()
      try {
        await deleteDoc(doc(db, 'users', uid))
        console.log('CLEANUP  profile doc deleted')
      } catch (err) {
        console.log(`CLEANUP  profile doc NOT deleted (${err.code ?? err.message}) — remove it from the Firebase console if it exists`)
      }
      try {
        await deleteUser(credential.user)
        console.log('CLEANUP  test Auth user deleted (client SDK)')
      } catch {
        await deleteAuthUserViaRest(idToken)
        console.log('CLEANUP  test Auth user deleted (REST API)')
      }
    } catch (err) {
      console.log(`CLEANUP  failed: ${err.code ?? err.message} — test user ${email} (uid ${uid}) may need manual removal from the Firebase console`)
    }
  }
}

const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} checks passed`)
process.exit(failed === 0 ? 0 : 1)
