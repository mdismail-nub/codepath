/**
 * CodePath demo-data seed script.
 *
 * Populates Firestore with clearly labelled demonstration problems and
 * contests (every document has `isDemo: true` and the UI shows a
 * "Demo data" badge next to them).
 *
 * The seed is idempotent: problems are upserted by `slug` and contests by
 * title, and hidden test cases use deterministic document ids, so re-running
 * it updates the demo data instead of duplicating it.
 *
 * Usage:
 *   1. Copy `.env.example` to `.env` and fill in your Firebase credentials.
 *   2. Run:  node --env-file=.env scripts/seed.mjs
 *
 * The script only writes problems, contests, and a small meta document.
 * It does NOT create auth users — create your own account through the app's
 * registration page, then promote it to admin from the Firebase console
 * (Firestore → users/{uid} → role: "admin") if you need admin access.
 *
 * Requires the Firebase env vars: VITE_FIREBASE_API_KEY,
 * VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID,
 * VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID,
 * VITE_FIREBASE_APP_ID, plus SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD (the
 * admin account used to write the admin-only data).
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initializeApp } from 'firebase/app'
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth'
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  getFirestore,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore'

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
const pickSeedConfig = (envVal, cfgVal) => {
  const fromEnv = pickUsable(envVal)
  if (fromEnv) return fromEnv
  return allowBundledFallback ? pickUsable(cfgVal) : ''
}

const firebaseConfig = {
  apiKey: pickSeedConfig(process.env.VITE_FIREBASE_API_KEY, appletConfig.apiKey),
  authDomain: pickSeedConfig(process.env.VITE_FIREBASE_AUTH_DOMAIN, appletConfig.authDomain),
  projectId: envProjectId || (allowBundledFallback ? bundledProjectId : ''),
  storageBucket: pickSeedConfig(process.env.VITE_FIREBASE_STORAGE_BUCKET, appletConfig.storageBucket),
  messagingSenderId: pickSeedConfig(
    process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appletConfig.messagingSenderId,
  ),
  appId: pickSeedConfig(process.env.VITE_FIREBASE_APP_ID, appletConfig.appId),
}

const missing = Object.entries(firebaseConfig)
  .filter(([, value]) => !value)
  .map(([key]) => key)
if (missing.length > 0) {
  console.error(`Missing Firebase configuration fields: ${missing.join(', ')}`)
  console.error('Provide .env or firebase-applet-config.json before running scripts/seed.mjs.')
  process.exit(1)
}

const rawDatabaseId = pickSeedConfig(process.env.VITE_FIREBASE_DATABASE_ID, appletConfig.firestoreDatabaseId)
const databaseId = rawDatabaseId && rawDatabaseId !== '(default)' ? rawDatabaseId : ''
const app = initializeApp(firebaseConfig)
const db = databaseId ? getFirestore(app, databaseId) : getFirestore(app)

// Demo problems/contests are admin-only writes under firestore.rules, so
// the seed signs in as an admin. Provide SEED_ADMIN_EMAIL and
// SEED_ADMIN_PASSWORD in .env (the admin account is created in the Firebase
// console: Authentication → Add user, then users/{uid} → role: "admin").
const auth = getAuth(app)
if (!process.env.SEED_ADMIN_EMAIL || !process.env.SEED_ADMIN_PASSWORD) {
  console.error('Missing SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD in .env')
  console.error('Create an admin user in the Firebase console first, then re-run.')
  process.exit(1)
}
await signInWithEmailAndPassword(
  auth,
  process.env.SEED_ADMIN_EMAIL,
  process.env.SEED_ADMIN_PASSWORD,
)
console.log(`Signed in as admin ${process.env.SEED_ADMIN_EMAIL}`)

const now = Date.now()
const day = 24 * 60 * 60 * 1000
const hour = 60 * 60 * 1000

const demoProblems = [
  {
    title: 'Hello, CodePath',
    slug: 'hello-codepath',
    problemCode: 'CP-1001',
    difficulty: 'Easy',
    tags: ['implementation', 'beginner'],
    description:
      'Write a program that prints exactly "Hello, CodePath" followed by a newline.\n\nThis is the traditional first problem on the platform — there is no trick, just get something running and submitted.',
    inputFormat: 'There is no input.',
    outputFormat: 'Print the single line "Hello, CodePath".',
    constraints: 'None.',
    sampleTestCases: [
      {
        input: '',
        output: 'Hello, CodePath',
        explanation: 'With no input, the program just prints the required line.',
      },
      {
        input: '',
        output: 'Hello, CodePath',
        explanation: 'The output is the same for every run.',
      },
    ],
    hiddenTestCases: [
      { input: '', output: 'Hello, CodePath' },
      { input: '', output: 'Hello, CodePath' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 96,
    totalSubmissions: 1240,
  },
  {
    title: 'Two Sum',
    slug: 'two-sum',
    problemCode: 'CP-1002',
    difficulty: 'Easy',
    tags: ['array', 'hash map'],
    description:
      'Given an array of integers nums and an integer target, return the indices of the two numbers that add up to target.\n\nYou may assume that each input has exactly one solution, and you may not use the same element twice. You can return the answer in any order.',
    inputFormat:
      'The first line contains an integer n, the length of nums.\nThe second line contains n space-separated integers nums[0..n-1].\nThe third line contains the integer target.',
    outputFormat: 'Print two space-separated integers: the indices of the two numbers.',
    constraints: '2 ≤ n ≤ 10^4, -10^9 ≤ nums[i] ≤ 10^9, -10^9 ≤ target ≤ 10^9.',
    sampleTestCases: [
      {
        input: '4\n2 7 11 15\n9',
        output: '0 1',
        explanation: 'nums[0] + nums[1] = 2 + 7 = 9, so the answer is indices 0 and 1.',
      },
      {
        input: '3\n3 2 4\n6',
        output: '1 2',
        explanation: 'nums[1] + nums[2] = 2 + 4 = 6.',
      },
    ],
    hiddenTestCases: [
      { input: '2\n-1 -2\n-3', output: '0 1' },
      { input: '5\n1 2 3 4 5\n9', output: '3 4' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 78,
    totalSubmissions: 3120,
  },
  {
    title: 'Reverse a String',
    slug: 'reverse-a-string',
    problemCode: 'CP-1003',
    difficulty: 'Easy',
    tags: ['string', 'two pointers'],
    description:
      'Given a string s, return the string reversed.\n\nReversing a string means the first character becomes the last and the last becomes the first.',
    inputFormat: 'A single line containing the string s.',
    outputFormat: 'Print the reversed string.',
    constraints: '1 ≤ |s| ≤ 10^5. The string contains only lowercase English letters.',
    sampleTestCases: [
      {
        input: 'codepath',
        output: 'htapedoc',
        explanation: 'Reading "codepath" backwards gives "htapedoc".',
      },
      {
        input: 'a',
        output: 'a',
        explanation: 'A single character reversed is itself.',
      },
    ],
    hiddenTestCases: [
      { input: 'hello', output: 'olleh' },
      { input: 'abcd', output: 'dcba' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 91,
    totalSubmissions: 980,
  },
  {
    title: 'FizzBuzz',
    slug: 'fizzbuzz',
    problemCode: 'CP-1004',
    difficulty: 'Easy',
    tags: ['implementation', 'math'],
    description:
      'Given an integer n, print the numbers from 1 to n, one per line. For multiples of 3 print "Fizz" instead of the number, for multiples of 5 print "Buzz", and for multiples of both 3 and 5 print "FizzBuzz".',
    inputFormat: 'A single integer n.',
    outputFormat: 'Print n lines: the FizzBuzz sequence from 1 to n.',
    constraints: '1 ≤ n ≤ 10^5.',
    sampleTestCases: [
      {
        input: '5',
        output: '1\n2\nFizz\n4\nBuzz',
        explanation: '3 is a multiple of 3 (Fizz) and 5 is a multiple of 5 (Buzz).',
      },
      {
        input: '15',
        output: '1\n2\nFizz\n4\nBuzz\nFizz\n7\n8\nFizz\nBuzz\n11\nFizz\n13\n14\nFizzBuzz',
        explanation: '15 is a multiple of both 3 and 5, so it prints FizzBuzz.',
      },
    ],
    hiddenTestCases: [
      { input: '1', output: '1' },
      { input: '3', output: '1\n2\nFizz' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 94,
    totalSubmissions: 2100,
  },
  {
    title: 'Valid Parentheses',
    slug: 'valid-parentheses',
    problemCode: 'CP-1005',
    difficulty: 'Medium',
    tags: ['stack', 'string'],
    description:
      'Given a string s containing just the characters "(", ")", "{", "}", "[" and "]", determine if the input string is valid.\n\nAn input string is valid if open brackets are closed by the same type of brackets, and open brackets are closed in the correct order. Every close bracket has a corresponding open bracket of the same type.',
    inputFormat: 'A single line containing the string s.',
    outputFormat: 'Print "true" if the string is valid, otherwise print "false".',
    constraints: '1 ≤ s.length ≤ 10^4. s consists of parentheses only.',
    sampleTestCases: [
      {
        input: '()[]{}',
        output: 'true',
        explanation: 'Each pair opens and closes in the correct order.',
      },
      {
        input: '([)]',
        output: 'false',
        explanation: 'The "(" is closed by ")" only after "[" was opened, so the order is wrong.',
      },
    ],
    hiddenTestCases: [
      { input: '{[]}', output: 'true' },
      { input: '(((', output: 'false' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 200,
    status: 'published',
    acceptanceRate: 62,
    totalSubmissions: 1875,
  },
  {
    title: 'Longest Substring Without Repeating Characters',
    slug: 'longest-substring-without-repeating-characters',
    problemCode: 'CP-1006',
    difficulty: 'Medium',
    tags: ['string', 'sliding window', 'hash map'],
    description:
      'Given a string s, find the length of the longest substring without repeating characters.\n\nA substring is a contiguous sequence of characters within the string.',
    inputFormat: 'A single line containing the string s.',
    outputFormat: 'Print a single integer: the length of the longest substring without repeating characters.',
    constraints:
      '0 ≤ s.length ≤ 5 × 10^4. s consists of English letters, digits, symbols and spaces.',
    sampleTestCases: [
      {
        input: 'abcabcbb',
        output: '3',
        explanation: 'The longest substring without repeats is "abc", of length 3.',
      },
      {
        input: 'bbbbb',
        output: '1',
        explanation: 'Every substring longer than 1 repeats "b", so the answer is 1.',
      },
    ],
    hiddenTestCases: [
      { input: 'pwwkew', output: '3' },
      { input: '', output: '0' },
    ],
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    points: 200,
    status: 'published',
    acceptanceRate: 48,
    totalSubmissions: 1430,
  },
  {
    title: 'Coin Change',
    slug: 'coin-change',
    problemCode: 'CP-1007',
    difficulty: 'Medium',
    tags: ['dynamic programming'],
    description:
      'You are given an integer array coins representing coins of different denominations and an integer amount representing a total amount of money. Return the fewest number of coins that you need to make up that amount. If that amount cannot be made up by any combination of the coins, return -1.\n\nYou may assume that you have an infinite number of each kind of coin.',
    inputFormat:
      'The first line contains an integer n, the number of coin denominations.\nThe second line contains n space-separated integers (the denominations).\nThe third line contains the integer amount.',
    outputFormat: 'Print the fewest number of coins needed, or -1 if the amount cannot be made.',
    constraints: '1 ≤ n ≤ 12, 1 ≤ coins[i] ≤ 2^31 - 1, 0 ≤ amount ≤ 10^4.',
    sampleTestCases: [
      {
        input: '3\n1 2 5\n11',
        output: '3',
        explanation: '11 = 5 + 5 + 1, which uses 3 coins — the fewest possible.',
      },
      {
        input: '1\n2\n3',
        output: '-1',
        explanation: 'With only 2-value coins, 3 can never be formed.',
      },
    ],
    hiddenTestCases: [
      { input: '3\n1 2 5\n0', output: '0' },
      { input: '2\n1 3\n7', output: '3' },
    ],
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    points: 200,
    status: 'published',
    acceptanceRate: 41,
    totalSubmissions: 1120,
  },
  {
    title: 'Median of Two Sorted Arrays',
    slug: 'median-of-two-sorted-arrays',
    problemCode: 'CP-1008',
    difficulty: 'Hard',
    tags: ['array', 'binary search'],
    description:
      'Given two sorted arrays nums1 and nums2 of size m and n respectively, return the median of the two sorted arrays.\n\nThe overall run time complexity should be O(log (m+n)).',
    inputFormat:
      'The first line contains two integers m and n.\nThe second line contains m space-separated integers (nums1, sorted).\nThe third line contains n space-separated integers (nums2, sorted).\nEither array may be empty.',
    outputFormat:
      'Print the median. Print it as an integer when it is whole, otherwise print it with one decimal place.',
    constraints: '0 ≤ m, n ≤ 1000, 1 ≤ m + n ≤ 2000, -10^6 ≤ nums1[i], nums2[i] ≤ 10^6.',
    sampleTestCases: [
      {
        input: '2 1\n1 3\n2',
        output: '2',
        explanation: 'Merged: [1, 2, 3]. The median is 2.',
      },
      {
        input: '2 2\n1 2\n3 4',
        output: '2.5',
        explanation: 'Merged: [1, 2, 3, 4]. The median is (2 + 3) / 2 = 2.5.',
      },
    ],
    hiddenTestCases: [
      { input: '1 1\n0\n0', output: '0' },
      { input: '0 3\n\n1 2 3', output: '2' },
    ],
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    points: 300,
    status: 'published',
    acceptanceRate: 29,
    totalSubmissions: 640,
  },
]

const demoContests = [
  {
    title: 'CodePath Weekly #12',
    description:
      'Our weekly rated contest: five problems, two hours, one leaderboard. Open to all participants.',
    status: 'upcoming',
    startAt: new Date(now + 2 * day),
    endAt: new Date(now + 2 * day + 2 * hour),
    durationMinutes: 120,
    problemIds: ['hello-codepath', 'two-sum'],
    lifecycle: 'published',
    visibility: 'public',
    registrationDeadline: null,
    bannerUrl: null,
    accessCodeHash: null,
    passwordHash: null,
    contestProblems: [
      { problemId: 'hello-codepath', letter: 'A', points: 100, order: 0, availableAt: null },
      { problemId: 'two-sum', letter: 'B', points: 100, order: 1, availableAt: null },
    ],
  },
  {
    title: 'Beginner Sprint',
    description:
      'A friendly 90-minute contest with easy problems — perfect for your first contest.',
    status: 'upcoming',
    startAt: new Date(now + 5 * day),
    endAt: new Date(now + 5 * day + 90 * 60 * 1000),
    durationMinutes: 90,
    problemIds: ['hello-codepath', 'reverse-a-string', 'fizzbuzz'],
    lifecycle: 'published',
    visibility: 'public',
    registrationDeadline: null,
    bannerUrl: null,
    accessCodeHash: null,
    passwordHash: null,
    contestProblems: [
      { problemId: 'hello-codepath', letter: 'A', points: 100, order: 0, availableAt: null },
      { problemId: 'reverse-a-string', letter: 'B', points: 100, order: 1, availableAt: null },
      { problemId: 'fizzbuzz', letter: 'C', points: 100, order: 2, availableAt: null },
    ],
  },
  {
    title: 'CodePath Weekly #11',
    description: 'Last week’s rated contest. Standings are final.',
    status: 'ended',
    startAt: new Date(now - 5 * day),
    endAt: new Date(now - 5 * day + 2 * hour),
    durationMinutes: 120,
    problemIds: [],
    lifecycle: 'published',
    visibility: 'public',
    registrationDeadline: null,
    bannerUrl: null,
    accessCodeHash: null,
    passwordHash: null,
    contestProblems: [],
  },
  {
    title: 'Data Structures Duel',
    description:
      'Stacks, queues, trees, and graphs — a contest for data structure lovers.',
    status: 'upcoming',
    startAt: new Date(now + 9 * day),
    endAt: new Date(now + 9 * day + 3 * hour),
    durationMinutes: 180,
    problemIds: [],
    lifecycle: 'published',
    visibility: 'public',
    registrationDeadline: null,
    bannerUrl: null,
    accessCodeHash: null,
    passwordHash: null,
    contestProblems: [],
  },
]

function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
}

/** Find the document id of an existing document by a unique field, if any. */
async function findDocId(collectionName, field, value) {
  const snapshot = await getDocs(
    query(collection(db, collectionName), where(field, '==', value)),
  )
  return snapshot.empty ? null : snapshot.docs[0].id
}

async function main() {
  let hiddenFailed = false

  console.log('Seeding demo problems…')
  for (const problem of demoProblems) {
    const { hiddenTestCases, ...fields } = problem
    const existingId = await findDocId('problems', 'slug', problem.slug)
    const ref = existingId
      ? doc(db, 'problems', existingId)
      : doc(db, 'problems', problem.slug)
    const data = {
      ...fields,
      sampleTestCaseCount: problem.sampleTestCases.length,
      hiddenTestCaseCount: hiddenTestCases.length,
      isDemo: true,
      updatedAt: serverTimestamp(),
    }
    if (!existingId) data.createdAt = serverTimestamp()
    await setDoc(ref, data, { merge: true })

    // Hidden cases: deterministic ids so re-runs upsert instead of duplicating.
    try {
      const hiddenRef = collection(db, 'problems', ref.id, 'hiddenTestCases')
      const wantedIds = new Set(
        hiddenTestCases.map((_, i) => `${problem.slug}-hidden-${i + 1}`),
      )
      const existing = await getDocs(hiddenRef)
      for (const d of existing.docs) {
        if (!wantedIds.has(d.id)) await deleteDoc(d.ref)
      }
      for (let i = 0; i < hiddenTestCases.length; i++) {
        await setDoc(doc(hiddenRef, `${problem.slug}-hidden-${i + 1}`), hiddenTestCases[i])
      }
    } catch (error) {
      hiddenFailed = true
      console.error(
        `  ! Could not write hidden test cases for ${problem.problemCode}:`,
        error.code ?? error.message,
      )
    }
  }
  console.log(`  ✓ ${demoProblems.length} problems`)

  console.log('Seeding demo contests…')
  for (const contest of demoContests) {
    const existingId = await findDocId('contests', 'title', contest.title)
    const ref = existingId
      ? doc(db, 'contests', existingId)
      : doc(db, 'contests', slugify(contest.title))
    const data = {
      ...contest,
      startAt: Timestamp.fromDate(contest.startAt),
      endAt: Timestamp.fromDate(contest.endAt),
      isDemo: true,
    }
    // Preserve the original createdAt on re-runs.
    if (!existingId) data.createdAt = serverTimestamp()
    await setDoc(ref, data, { merge: true })
  }
  console.log(`  ✓ ${demoContests.length} contests`)

  await setDoc(doc(db, 'meta', 'platform'), {
    seededAt: serverTimestamp(),
    demoData: true,
    note: 'Demo problems and contests seeded by scripts/seed.mjs.',
  })
  console.log('  ✓ meta/platform marker')

  console.log('\nDone. Demo data is live in Firestore.')
  if (hiddenFailed) {
    console.error(
      '\nWARNING: some hidden test cases were NOT written (permission-denied). ' +
        'The updated firestore.rules have probably not been published yet — ' +
        'publish them, then re-run this seed.',
    )
    process.exit(1)
  }
  console.log('Note: to create an admin, register an account in the app, then set')
  console.log('role: "admin" on that user document in the Firebase console.')
  process.exit(0)
}

main().catch((error) => {
  console.error('Seed failed:', error)
  process.exit(1)
})
