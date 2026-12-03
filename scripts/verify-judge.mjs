/**
 * CodePath judge verification (Prompt 3).
 *
 * Two modes:
 *
 *   LOCAL (no argument) — `npm run verify-judge`
 *     Runs scripts/verify-judge-local.ts only: live Judge0 execution
 *     against the public ce.judge0.com instance across the five required
 *     scenarios in Python 3, C++17 and Java 17, the offline JWT verifier
 *     unit test, verdict mapping, and the submit-payload leak check.
 *     Makes NO Google calls: no tokeninfo, no Identity Toolkit sign-in,
 *     no Firestore access. This is the mode that runs in this
 *     environment.
 *
 *   PRODUCTION (base URL argument) — `npm run verify-judge -- <baseUrl>`
 *     Runs the judge function end to end at that URL as the admin
 *     account (SEED_ADMIN_*): the full authenticated submit round-trip
 *     (caller token verification against Google's live JWKS, judge
 *     service sign-in, hidden-case fetch from Firestore, submission
 *     document verdict write-back), plus the hidden-test leak assertion.
 *     NOT run in this environment — it needs Google sign-in, which the
 *     user has asked not to be prompted for again. Run it from a
 *     production context (or after deploy, by the parent agent) instead.
 */
import { initializeApp } from 'firebase/app'
import { getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  serverTimestamp,
} from 'firebase/firestore'

// Local mode dispatch — before any env checks or Firebase setup.
if (process.argv[2] === undefined) {
  const { spawn } = await import('node:child_process')
  const child = spawn('npx', ['tsx', 'scripts/verify-judge-local.ts'], {
    cwd: new URL('..', import.meta.url).pathname,
    stdio: 'inherit',
  })
  const code = await new Promise((resolve) => child.on('exit', resolve))
  process.exit(typeof code === 'number' ? code : 1)
}

console.log(
  'PRODUCTION CHECK — authenticated end-to-end judge test against a deployed URL.\n' +
    'This mode signs in with Google services and is not run in the local environment.',
)

const BASE_URL = process.argv[2].replace(/\/$/, '')
const PROBLEM_CODE = 'CP-1002'

const required = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'SEED_ADMIN_EMAIL',
  'SEED_ADMIN_PASSWORD',
  'JUDGE_SERVICE_EMAIL',
  'JUDGE_SERVICE_PASSWORD',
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
const failures = []
function check(name, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed++
    failures.push(name)
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Stay under the function's 10 req/min per-caller rate limit.
let lastCallAt = 0
async function throttled(fn) {
  const wait = 6500 - (Date.now() - lastCallAt)
  if (wait > 0) await sleep(wait)
  lastCallAt = Date.now()
  return fn()
}

async function judge(body, idToken) {
  const res = await fetch(`${BASE_URL}/api/judge/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, idToken }),
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

const PROGRAMS = {
  python3: {
    correct: `import sys


def solve() -> None:
    data = sys.stdin.read().strip().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1 + n]))
    target = int(data[1 + n])
    seen = {}
    for i, x in enumerate(nums):
        if target - x in seen:
            print(f"{seen[target - x]} {i}")
            return
        seen[x] = i


if __name__ == "__main__":
    solve()
`,
    wrong: `print("0 0")
`,
    compileError: `def solve(:
    pass
`,
    infiniteLoop: `while True:
    pass
`,
    runtimeError: `print(1 / 0)
`,
    mleProbe: `x = [0] * (10 ** 9)
print(len(x))
`,
  },
  cpp17: {
    correct: `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n;
    if (!(cin >> n)) return 0;
    vector<long long> a(n);
    for (int i = 0; i < n; i++) cin >> a[i];
    long long target;
    cin >> target;
    unordered_map<long long, int> seen;
    for (int i = 0; i < n; i++) {
        auto it = seen.find(target - a[i]);
        if (it != seen.end()) {
            cout << it->second << ' ' << i << '\\n';
            return 0;
        }
        seen[a[i]] = i;
    }
    return 0;
}
`,
    wrong: `#include <bits/stdc++.h>
using namespace std;
int main() {
    cout << "0 0\\n";
    return 0;
}
`,
    compileError: `#include <bits/stdc++.h>
using namespace std;
int main( {
    return 0;
}
`,
    infiniteLoop: `int main() {
    while (true) {}
    return 0;
}
`,
    runtimeError: `#include <bits/stdc++.h>
using namespace std;
int main() {
    volatile int z = 0;
    int x = 1 / z;
    cout << x << '\\n';
    return 0;
}
`,
    mleProbe: `#include <bits/stdc++.h>
using namespace std;
int main() {
    vector<char> v;
    v.resize(1024 * 1024 * 1024);
    cout << v.size() << '\\n';
    return 0;
}
`,
  },
  java17: {
    correct: `import java.util.*;

public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        int n = sc.nextInt();
        long[] a = new long[n];
        for (int i = 0; i < n; i++) a[i] = sc.nextLong();
        long target = sc.nextLong();
        Map<Long, Integer> seen = new HashMap<>();
        for (int i = 0; i < n; i++) {
            if (seen.containsKey(target - a[i])) {
                System.out.println(seen.get(target - a[i]) + " " + i);
                return;
            }
            seen.put(a[i], i);
        }
        sc.close();
    }
}
`,
    wrong: `public class Main {
    public static void main(String[] args) {
        System.out.println("0 0");
    }
}
`,
    compileError: `public class Main {
    public static void main(String[] args) {
        int x = ;
    }
}
`,
    infiniteLoop: `public class Main {
    public static void main(String[] args) {
        while (true) {}
    }
}
`,
    runtimeError: `public class Main {
    public static void main(String[] args) {
        int x = 1 / 0;
        System.out.println(x);
    }
}
`,
  },
}

const EXPECTED = {
  correct: 'accepted',
  wrong: 'wrong-answer',
  compileError: 'compilation-error',
  infiniteLoop: 'time-limit-exceeded',
  runtimeError: 'runtime-error',
}

async function main() {
  // Caller: admin account.
  await signInWithEmailAndPassword(
    auth,
    process.env.SEED_ADMIN_EMAIL,
    process.env.SEED_ADMIN_PASSWORD,
  )
  const idToken = await auth.currentUser.getIdToken()
  const callerUid = auth.currentUser.uid

  // Resolve the Two Sum document id by problemCode.
  const problemsSnap = await getDocs(collection(db, 'problems'))
  const twoSum = problemsSnap.docs.find((d) => d.data().problemCode === PROBLEM_CODE)
  check('Two Sum problem (CP-1002) exists', Boolean(twoSum))
  if (!twoSum) {
    process.exit(1)
  }
  const problemId = twoSum.id

  // Read hidden cases as admin ONLY to assert they never leak.
  const hiddenSnap = await getDocs(
    collection(db, 'problems', problemId, 'hiddenTestCases'),
  )
  const hiddenStrings = []
  hiddenSnap.docs.forEach((d) => {
    const data = d.data()
    if (typeof data.input === 'string') hiddenStrings.push(data.input)
    if (typeof data.output === 'string') hiddenStrings.push(data.output)
  })
  check('hidden test cases exist for leak check', hiddenStrings.length > 0, `${hiddenStrings.length} values`)

  const createdSubmissionIds = []
  async function submitScenario(languageKey, scenario, expected) {
    const source = PROGRAMS[languageKey][scenario]
    const ref = await addDoc(collection(db, 'submissions'), {
      userId: callerUid,
      problemId,
      problemTitle: 'Two Sum',
      problemCode: PROBLEM_CODE,
      language: languageKey,
      languageKey,
      code: source,
      status: 'pending',
      verdict: 'Pending',
      createdAt: serverTimestamp(),
    })
    createdSubmissionIds.push(ref.id)
    const { status, data } = await throttled(() =>
      judge(
        { problemId, languageKey, source, mode: 'submit', submissionId: ref.id },
        idToken,
      ),
    )
    const label = `${languageKey}/${scenario}`
    check(`${label}: HTTP ${status}`, status === 200, data.error ?? '')
    check(`${label}: verdict is ${expected}`, data.verdict === expected, `got ${data.verdict}`)
    // No hidden content in the response.
    const raw = JSON.stringify(data)
    const leaked = hiddenStrings.filter((s) => s.length > 0 && raw.includes(s))
    check(`${label}: no hidden test content in response`, leaked.length === 0)
    check(`${label}: no stdout/expected_output in response`, !('stdout' in (data.cases?.[0] ?? {})) && !raw.includes('expected_output'))
    // Submission document got its verdict written back.
    const snap = await getDoc(doc(db, 'submissions', ref.id))
    const saved = snap.data()
    check(
      `${label}: submission doc updated`,
      saved?.status === expected,
      `status=${saved?.status} score=${saved?.score} passed=${saved?.passedCases}/${saved?.totalCases}`,
    )
    return data
  }

  // Run mode: correct Python against the samples only (no submission doc).
  const runRes = await throttled(() =>
    judge(
      { problemId, languageKey: 'python3', source: PROGRAMS.python3.correct, mode: 'run' },
      idToken,
    ),
  )
  check('run/python3-correct: HTTP 200', runRes.status === 200, runRes.data.error ?? '')
  check('run/python3-correct: verdict accepted', runRes.data.verdict === 'accepted', `got ${runRes.data.verdict}`)
  check(
    'run/python3-correct: samples reported',
    runRes.data.passedCases === runRes.data.totalCases && runRes.data.totalCases > 0,
    `${runRes.data.passedCases}/${runRes.data.totalCases}`,
  )

  // Five required scenarios x three languages (submit mode).
  for (const languageKey of ['python3', 'cpp17', 'java17']) {
    for (const scenario of ['correct', 'wrong', 'compileError', 'infiniteLoop', 'runtimeError']) {
      await submitScenario(languageKey, scenario, EXPECTED[scenario])
    }
  }

  // MLE probe (extra): record what Judge0 actually returns for OOM.
  for (const languageKey of ['python3', 'cpp17']) {
    const source = PROGRAMS[languageKey].mleProbe
    const ref = await addDoc(collection(db, 'submissions'), {
      userId: callerUid,
      problemId,
      problemTitle: 'Two Sum',
      problemCode: PROBLEM_CODE,
      language: languageKey,
      languageKey,
      code: source,
      status: 'pending',
      verdict: 'Pending',
      createdAt: serverTimestamp(),
    })
    createdSubmissionIds.push(ref.id)
    const { status, data } = await throttled(() =>
      judge(
        { problemId, languageKey, source, mode: 'submit', submissionId: ref.id },
        idToken,
      ),
    )
    console.log(
      `INFO  mle-probe/${languageKey}: HTTP ${status}, verdict=${data.verdict} ` +
        `(cases: ${JSON.stringify((data.cases ?? []).map((c) => c.verdict))})`,
    )
  }

  // Cleanup: delete test submissions (as admin).
  for (const sid of createdSubmissionIds) {
    await deleteDoc(doc(db, 'submissions', sid)).catch(() => undefined)
  }
  console.log(`CLEANUP  ${createdSubmissionIds.length} test submission docs deleted`)
  await signOut(auth)

  console.log(`\n${passed}/${passed + failed} checks passed`)
  if (failed > 0) console.log('Failed:', failures.join(', '))
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('Verification failed:', error)
  process.exit(1)
})
