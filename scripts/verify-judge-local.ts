/**
 * CodePath judge LOCAL verification (Prompt 3).
 *
 * Runs WITHOUT any Google calls: no tokeninfo, no Identity Toolkit
 * sign-in, no Firestore access. It tests, against the public Judge0
 * instance (https://ce.judge0.com — no credentials are sent):
 *   - the five required scenarios (correct, wrong answer, compilation
 *     error, infinite loop / timeout, runtime error) in Python 3, C++17
 *     and Java 17, via the same runOneCaseJudge0 + verdict mapping the
 *     serverless function uses;
 *   - an MLE probe (records what Judge0 actually returns);
 *   - the offline JWT verifier (verifyJwtWithJwks) with a locally
 *     generated RSA key pair — a test JWT is signed here and verified
 *     through the same code path the function uses, using a locally
 *     constructed JWKS. Google is never contacted.
 *   - the submit-response builder, asserting no hidden test content
 *     (no stdout, no expected output) can appear in a submit payload.
 *
 * Run:  npx tsx scripts/verify-judge-local.ts
 * (invoked by `npm run verify-judge` with no arguments).
 *
 * What this does NOT test (needs production): the authenticated
 * submit round-trip — caller token verification against Google's live
 * JWKS, the judge service sign-in, hidden-case fetch from Firestore,
 * and the submission-document verdict write-back. See
 * scripts/verify-judge.mjs -- <deployed base URL> for that check.
 */
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { createServer } from 'node:http'
import {
  buildStandingsRows,
  buildSubmitPayload,
  handleJudgeRequest,
  judge0ToVerdict,
  LANGUAGES,
  outputsMatch,
  resolveServerFirebaseConfig,
  runOneCaseJudge0,
  validateContestSubmission,
  validateSubmissionBinding,
  verifyJwtWithJwks,
  type JudgeHandlerDeps,
} from '../api/judge/run.ts'

const JUDGE0_URL = 'https://ce.judge0.com'
const PROJECT_ID = 'codepath-3c65b'
// Two Sum sample 1, copied from the public seed data (scripts/seed.mjs).
const SAMPLE = { input: '4\n2 7 11 15\n9', output: '0 1' }

let passed = 0
let failed = 0
const failures: string[] = []
function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed++
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed++
    failures.push(name)
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// --- Offline JWT verifier unit tests (no network) --------------------------
function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function signTestJwt(
  privateKey: KeyObject,
  kid: string,
  payload: Record<string, unknown>,
): string {
  const header = { alg: 'RS256', kid, typ: 'JWT' }
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  const signature = signer.sign(privateKey)
  return `${signingInput}.${b64url(signature)}`
}

function testOfflineVerifier() {
  console.log('--- offline JWT verifier ---')
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  jwk.kid = 'test-kid-1'
  jwk.alg = 'RS256'
  jwk.use = 'sig'
  const jwks = { keys: [jwk] } as Parameters<typeof verifyJwtWithJwks>[1]
  const now = Math.floor(Date.now() / 1000)
  const basePayload = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: 'test-user-123',
    iat: now,
    exp: now + 3600,
  }

  const valid = signTestJwt(privateKey, 'test-kid-1', basePayload)
  try {
    const { uid } = verifyJwtWithJwks(valid, jwks, PROJECT_ID)
    check('jwt: valid token verifies', uid === 'test-user-123', `uid=${uid}`)
  } catch (err) {
    check('jwt: valid token verifies', false, (err as Error).message)
  }

  const expectReject = (name: string, token: string) => {
    try {
      verifyJwtWithJwks(token, jwks, PROJECT_ID)
      check(name, false, 'was accepted, should have been rejected')
    } catch {
      check(name, true)
    }
  }

  expectReject(
    'jwt: wrong aud rejected',
    signTestJwt(privateKey, 'test-kid-1', { ...basePayload, aud: 'other-project' }),
  )
  expectReject(
    'jwt: wrong iss rejected',
    signTestJwt(privateKey, 'test-kid-1', {
      ...basePayload,
      iss: 'https://securetoken.google.com/other-project',
    }),
  )
  expectReject(
    'jwt: expired token rejected',
    signTestJwt(privateKey, 'test-kid-1', { ...basePayload, exp: now - 60 }),
  )
  expectReject(
    'jwt: unknown kid rejected',
    signTestJwt(privateKey, 'test-kid-999', basePayload),
  )
  expectReject(
    'jwt: tampered payload rejected',
    (() => {
      const parts = valid.split('.')
      const tampered = Buffer.from(JSON.stringify({ ...basePayload, sub: 'attacker' }))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '')
      return `${parts[0]}.${tampered}.${parts[2]}`
    })(),
  )
  expectReject(
    'jwt: tampered signature rejected',
    (() => {
      const parts = valid.split('.')
      const sig = parts[2]
      const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)
      return `${parts[0]}.${parts[1]}.${flipped}`
    })(),
  )
  expectReject(
    'jwt: alg=none rejected',
    (() => {
      const header = b64url(JSON.stringify({ alg: 'none', kid: 'test-kid-1', typ: 'JWT' }))
      const payload = b64url(JSON.stringify(basePayload))
      return `${header}.${payload}.`
    })(),
  )
}

// --- Judge0 scenario programs (same as the production verify script) -------
const PROGRAMS: Record<string, Record<string, string>> = {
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

const EXPECTED: Record<string, string> = {
  correct: 'accepted',
  wrong: 'wrong-answer',
  compileError: 'compilation-error',
  infiniteLoop: 'time-limit-exceeded',
  runtimeError: 'runtime-error',
}

async function testJudge0() {
  console.log('--- Judge0 scenarios (live, public ce.judge0.com) ---')
  for (const languageKey of ['python3', 'cpp17', 'java17']) {
    const language = LANGUAGES.find((l) => l.key === languageKey)
    if (!language) {
      check(`${languageKey}: language known`, false)
      continue
    }
    for (const scenario of ['correct', 'wrong', 'compileError', 'infiniteLoop', 'runtimeError']) {
      const source = PROGRAMS[languageKey][scenario]
      const label = `${languageKey}/${scenario}`
      try {
        const result = await runOneCaseJudge0(
          JUDGE0_URL,
          undefined,
          source,
          language,
          SAMPLE,
          1000,
          256,
        )
        check(
          `${label}: verdict is ${EXPECTED[scenario]}`,
          result.verdict === EXPECTED[scenario],
          `got ${result.verdict} (${result.timeMs ?? '?'} ms)`,
        )
      } catch (err) {
        check(`${label}: verdict is ${EXPECTED[scenario]}`, false, (err as Error).message)
      }
      await sleep(1500)
    }
  }

  // MLE probe: a program killed by the OOM killer exactly at the memory
  // limit must be reported as Memory Limit Exceeded, not Runtime Error.
  for (const languageKey of ['python3', 'cpp17']) {
    const language = LANGUAGES.find((l) => l.key === languageKey)
    if (!language) continue
    try {
      const result = await runOneCaseJudge0(
        JUDGE0_URL,
        undefined,
        PROGRAMS[languageKey].mleProbe,
        language,
        SAMPLE,
        1000,
        256,
      )
      check(
        `mle-probe/${languageKey}: verdict is memory-limit-exceeded`,
        result.verdict === 'memory-limit-exceeded',
        `got ${result.verdict} (${result.memoryKb ?? '?'} KB)`,
      )
    } catch (err) {
      check(`mle-probe/${languageKey}: verdict is memory-limit-exceeded`, false, (err as Error).message)
    }
    await sleep(1500)
  }
}

function testVerdictMapping() {
  console.log('--- verdict mapping / output normalisation ---')
  check('mapping: status 3 -> accepted', judge0ToVerdict(3, 'Accepted', '') === 'accepted')
  check('mapping: status 4 -> wrong-answer', judge0ToVerdict(4, 'Wrong Answer', '') === 'wrong-answer')
  check('mapping: status 5 -> time-limit-exceeded', judge0ToVerdict(5, 'Time Limit Exceeded', '') === 'time-limit-exceeded')
  check('mapping: status 6 -> compilation-error', judge0ToVerdict(6, 'Compilation Error', '') === 'compilation-error')
  check('mapping: status 11 -> runtime-error', judge0ToVerdict(11, 'Runtime Error (NZEC)', '') === 'runtime-error')
  check(
    'mapping: memory-limit text -> memory-limit-exceeded',
    judge0ToVerdict(11, 'Runtime Error (NZEC)', 'Memory Limit Exceeded') ===
      'memory-limit-exceeded',
  )
  check(
    'mapping: Python SyntaxError -> compilation-error',
    judge0ToVerdict(
      11,
      'Runtime Error (NZEC)',
      '  File "script.py", line 1\n    def solve(:\n              ^\nSyntaxError: invalid syntax\n',
    ) === 'compilation-error',
  )
  check(
    'outputsMatch: trailing whitespace ignored',
    outputsMatch('0 1\n', '0 1') && outputsMatch('0 1  \n\n', '0 1\n'),
  )
  check('outputsMatch: different output rejected', !outputsMatch('0 0', '0 1'))
}

function testSubmitPayloadShape() {
  console.log('--- submit payload shape (no hidden content) ---')
  const hiddenInput = 'HIDDEN_INPUT_9f3k2: 5\n1 2 3 4 5\n9'
  const hiddenOutput = 'HIDDEN_OUTPUT_9f3k2: 3 4'
  const payload = buildSubmitPayload({
    submissionId: 'test-submission-id',
    verdict: 'wrong-answer',
    timeMs: 42,
    memoryKb: 5120,
    passedCases: 0,
    totalCases: 2,
    score: 0,
    caseResults: [
      {
        verdict: 'wrong-answer',
        timeMs: 42,
        memoryKb: 5120,
        // A case whose stdout/stderr/compileOutput would leak secrets if copied.
        stdout: `program printed the answer for hidden input ${hiddenInput}: ${hiddenOutput}`,
        stderr: `leaked stderr ${hiddenInput}`,
        compileOutput: `leaked compile ${hiddenOutput}`,
      },
      {
        verdict: 'accepted',
        timeMs: 30,
        memoryKb: 4096,
        stdout: '0 1',
        stderr: '',
        compileOutput: '',
      },
    ],
  })
  const raw = JSON.stringify(payload)
  check('submit payload: no hidden input string', !raw.includes(hiddenInput))
  check('submit payload: no hidden output string', !raw.includes(hiddenOutput))
  check('submit payload: no top-level stdout/stderr/compileOutput', !('stdout' in payload) && !('stderr' in payload) && !('compileOutput' in payload))
  check(
    'submit payload: per-case entries have no stdout/stderr/compileOutput field',
    (() => {
      const c = (payload.cases as Array<Record<string, unknown>>)[0]
      return !('stdout' in c) && !('stderr' in c) && !('compileOutput' in c)
    })(),
  )
  check(
    'submit payload: per-case entries have no expected_output field',
    !raw.includes('expected_output'),
  )
  check(
    'submit payload: keeps verdict/time/memory/score',
    (payload as Record<string, unknown>).verdict === 'wrong-answer' &&
      (payload as Record<string, unknown>).score === 0 &&
      (payload as Record<string, unknown>).passedCases === 0,
  )
}

function testServerConfigResolution() {
  console.log('--- Priority 0 server config resolution ---')
  const bundled = {
    projectId: 'gen-lang-client-0370921259',
    apiKey: 'sandbox-key',
    firestoreDatabaseId: 'ai-studio-codepath-95ef7782-3fe5-4718-a358-9eeeee3249eb',
  }
  const prodDefault = resolveServerFirebaseConfig(
    { VITE_FIREBASE_PROJECT_ID: 'codepath-3c65b', VITE_FIREBASE_API_KEY: 'prod-key' },
    bundled,
  )
  check(
    'server config: overriding projectId without DB targets (default), not sandbox DB',
    prodDefault.projectId === 'codepath-3c65b' &&
      prodDefault.apiKey === 'prod-key' &&
      prodDefault.databaseId === '(default)',
    JSON.stringify(prodDefault),
  )
  const sandboxFallback = resolveServerFirebaseConfig({}, bundled)
  check(
    'server config: empty env uses bundled sandbox config',
    sandboxFallback.projectId === bundled.projectId &&
      sandboxFallback.databaseId === bundled.firestoreDatabaseId,
    JSON.stringify(sandboxFallback),
  )
  const explicitOverride = resolveServerFirebaseConfig(
    {
      VITE_FIREBASE_PROJECT_ID: 'codepath-3c65b',
      VITE_FIREBASE_API_KEY: 'prod-key',
      VITE_FIREBASE_DATABASE_ID: 'custom-db',
    },
    bundled,
  )
  check(
    'server config: explicit VITE_FIREBASE_DATABASE_ID is honored',
    explicitOverride.databaseId === 'custom-db',
  )
}

function fsDoc(fields: Record<string, unknown>, updateTime = '2026-12-03T00:00:00Z') {
  const encode = (v: unknown): Record<string, unknown> => {
    if (v === null || v === undefined) return { nullValue: null }
    if (typeof v === 'string') return { stringValue: v }
    if (typeof v === 'number') return { integerValue: String(v) }
    if (typeof v === 'boolean') return { booleanValue: v }
    if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } }
    if (typeof v === 'object') {
      const f: Record<string, unknown> = {}
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) f[k] = encode(val)
      return { mapValue: { fields: f } }
    }
    return { stringValue: String(v) }
  }
  const encodedFields: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) encodedFields[k] = encode(v)
  return { updateTime, fields: encodedFields }
}

function createMockRes() {
  const out: { statusCode: number; headers: Record<string, string>; body: Record<string, unknown> } = {
    statusCode: 0,
    headers: {},
    body: {},
  }
  const res = {
    setHeader(name: string, val: string) {
      out.headers[name] = val
    },
    status(code: number) {
      out.statusCode = code
      return {
        json(payload: Record<string, unknown>) {
          out.body = payload
        },
      }
    },
  }
  return { res, out }
}

async function testJudgeSecurityEndToEnd() {
  console.log('--- Priority 1A judge handler security & reliability ---')
  const baseSource = 'print(input())'
  const baseSubmission = {
    userId: 'user-1',
    problemId: 'prob-1',
    languageKey: 'python3',
    language: 'Python 3',
    code: baseSource,
    status: 'pending',
  }
  const baseProblem = {
    status: 'published',
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    sampleTestCases: [{ input: '1 2', output: '3' }],
  }

  function makeDeps(overrides: Partial<JudgeHandlerDeps> = {}): Partial<JudgeHandlerDeps> {
    return {
      now: () => 1_700_000_000_000,
      getConfig: () => ({
        projectId: 'codepath-3c65b',
        apiKey: 'fake-key',
        databaseId: '(default)',
        judgeEmail: 'judge@example.com',
        judgePassword: 'pw',
        judge0Url: 'http://127.0.0.1:0',
        judge0Key: undefined,
      }),
      verifyCallerToken: async () => 'user-1',
      checkRateLimit: async () => false,
      getServiceToken: async () => 'service-tok',
      firestoreGet: async (_p, _t, path) => {
        if (path === 'problems/prob-1') return fsDoc(baseProblem)
        if (path === 'submissions/sub-1') return fsDoc(baseSubmission, 'ts-v1')
        throw Object.assign(new Error('not found'), { status: 404 })
      },
      firestoreList: async () => [
        { input: 'SECRET_INPUT_ALPHA', output: 'SECRET_OUTPUT_ALPHA' },
        { input: 'SECRET_INPUT_BETA', output: 'SECRET_OUTPUT_BETA' },
      ],
      firestorePatchDocument: async () => undefined,
      runOneCase: async () => ({
        verdict: 'accepted',
        timeMs: 10,
        memoryKb: 1024,
        stdout: 'ok',
        stderr: '',
        compileOutput: '',
      }),
      refreshContestStandings: async () => undefined,
      ...overrides,
    }
  }

  // 1. Regression: code echoing hidden input to stderr/stdout/compileOutput must NOT leak
  {
    const patches: Array<{ path: string; fields: Record<string, unknown> }> = []
    const { res, out } = createMockRes()
    await handleJudgeRequest(
      {
        method: 'POST',
        body: {
          problemId: 'prob-1',
          languageKey: 'python3',
          source: baseSource,
          mode: 'submit',
          submissionId: 'sub-1',
          idToken: 'tok',
        },
      },
      res,
      makeDeps({
        firestorePatchDocument: async (_p, _t, path, fields) => {
          patches.push({ path, fields })
        },
        runOneCase: async (_u, _k, _s, _l, tc) => ({
          verdict: 'wrong-answer',
          timeMs: 12,
          memoryKb: 2048,
          stdout: `STDOUT:${tc.input}`,
          stderr: `STDERR:${tc.input}`,
          compileOutput: `COMPILE:${tc.output}`,
        }),
      }),
    )
    const respJson = JSON.stringify(out.body)
    const patchJson = JSON.stringify(patches)
    check(
      'judge: submit strips stdout/stderr/compileOutput from response & DB patch',
      out.statusCode === 200 &&
        !respJson.includes('SECRET_INPUT') &&
        !respJson.includes('SECRET_OUTPUT') &&
        !respJson.includes('STDERR:') &&
        !respJson.includes('COMPILE:') &&
        !patchJson.includes('SECRET_INPUT') &&
        !patchJson.includes('STDERR:') &&
        !patchJson.includes('COMPILE:'),
      `status=${out.statusCode}`,
    )
  }

  // 2. Source code binding mismatch -> 409 before loading hidden cases or Judge0
  {
    let listCalled = false
    let runCalled = false
    const { res, out } = createMockRes()
    await handleJudgeRequest(
      {
        method: 'POST',
        body: {
          problemId: 'prob-1',
          languageKey: 'python3',
          source: 'print("tampered")',
          mode: 'submit',
          submissionId: 'sub-1',
          idToken: 'tok',
        },
      },
      res,
      makeDeps({
        firestoreList: async () => {
          listCalled = true
          return []
        },
        runOneCase: async () => {
          runCalled = true
          throw new Error('should not execute')
        },
      }),
    )
    check(
      'judge binding: mismatched source returns 409 without Judge0 or hidden-test read',
      out.statusCode === 409 && !listCalled && !runCalled,
      `status=${out.statusCode}`,
    )
  }

  // 3. Language binding mismatch -> 409
  {
    let runCalled = false
    const { res, out } = createMockRes()
    await handleJudgeRequest(
      {
        method: 'POST',
        body: {
          problemId: 'prob-1',
          languageKey: 'cpp17',
          source: baseSource,
          mode: 'submit',
          submissionId: 'sub-1',
          idToken: 'tok',
        },
      },
      res,
      makeDeps({
        runOneCase: async () => {
          runCalled = true
          throw new Error('should not execute')
        },
      }),
    )
    check(
      'judge binding: mismatched languageKey returns 409 without running Judge0',
      out.statusCode === 409 && !runCalled,
      `status=${out.statusCode}`,
    )
    check(
      'validateSubmissionBinding: legacy doc without languageKey checks display name',
      validateSubmissionBinding({
        submission: {
          userId: 'u1',
          problemId: 'p1',
          status: 'pending',
          code: 'x',
          language: 'Python 3',
        },
        uid: 'u1',
        problemId: 'p1',
        language: LANGUAGES.find((l) => l.key === 'cpp17')!,
        source: 'x',
      })?.status === 409,
    )
  }

  // 4. Atomic claim / replay race: precondition failure returns 409; non-pending returns 409
  {
    let listCalled = false
    let runCalled = false
    let seenPrecondition: unknown = null
    const { res, out } = createMockRes()
    await handleJudgeRequest(
      {
        method: 'POST',
        body: {
          problemId: 'prob-1',
          languageKey: 'python3',
          source: baseSource,
          mode: 'submit',
          submissionId: 'sub-1',
          idToken: 'tok',
        },
      },
      res,
      makeDeps({
        firestorePatchDocument: async (_p, _t, _path, _f, _d, pre) => {
          seenPrecondition = pre
          throw Object.assign(new Error('ALREADY_EXISTS / FAILED_PRECONDITION'), { status: 409 })
        },
        firestoreList: async () => {
          listCalled = true
          return []
        },
        runOneCase: async () => {
          runCalled = true
          throw new Error('should not execute')
        },
      }),
    )
    check(
      'judge claim race: updateTime precondition sent & conflict returns 409 without execution',
      out.statusCode === 409 &&
        (seenPrecondition as { updateTime?: string })?.updateTime === 'ts-v1' &&
        !listCalled &&
        !runCalled,
      `status=${out.statusCode}`,
    )
  }

  // 5. Partial Judge0 failure on case 2 -> 502 and submission marked internal-error
  {
    const patches: Array<Record<string, unknown>> = []
    let callIdx = 0
    const { res, out } = createMockRes()
    await handleJudgeRequest(
      {
        method: 'POST',
        body: {
          problemId: 'prob-1',
          languageKey: 'python3',
          source: baseSource,
          mode: 'submit',
          submissionId: 'sub-1',
          idToken: 'tok',
        },
      },
      res,
      makeDeps({
        firestorePatchDocument: async (_p, _t, _path, fields) => {
          patches.push(fields)
        },
        runOneCase: async () => {
          callIdx += 1
          if (callIdx === 1) {
            return {
              verdict: 'accepted',
              timeMs: 10,
              memoryKb: 1024,
              stdout: '',
              stderr: '',
              compileOutput: '',
            }
          }
          throw new Error('Judge0 upstream 503')
        },
      }),
    )
    const lastPatch = patches[patches.length - 1]
    check(
      'judge failure: case 2 outage returns 502 and marks submission internal-error',
      out.statusCode === 502 && lastPatch?.status === 'internal-error',
      `status=${out.statusCode} final=${String(lastPatch?.status)}`,
    )
  }

  // 6. Rate limit enforcement -> 429
  {
    const { res, out } = createMockRes()
    await handleJudgeRequest(
      {
        method: 'POST',
        body: {
          problemId: 'prob-1',
          languageKey: 'python3',
          source: baseSource,
          mode: 'run',
          idToken: 'tok',
        },
      },
      res,
      makeDeps({
        checkRateLimit: async () => true,
      }),
    )
    check('judge rate limit: returns 429 when limit exceeded', out.statusCode === 429)
  }

  // 7. Judge0 transient 502 retry (local HTTP server, zero external calls)
  {
    let postCount = 0
    const server = createServer((req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/submissions')) {
        postCount += 1
        if (postCount === 1) {
          res.writeHead(502, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'bad gateway' }))
          return
        }
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ token: 'tok-retry-1' }))
        return
      }
      if (req.method === 'GET' && req.url?.startsWith('/submissions/tok-retry-1')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            token: 'tok-retry-1',
            status: { id: 3, description: 'Accepted' },
            stdout: Buffer.from('0 1\n').toString('base64'),
            stderr: null,
            compile_output: null,
            time: '0.02',
            memory: 2048,
          }),
        )
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    try {
      const py = LANGUAGES.find((l) => l.key === 'python3')!
      const result = await runOneCaseJudge0(
        `http://127.0.0.1:${addr.port}`,
        undefined,
        'print("0 1")',
        py,
        SAMPLE,
        1000,
        256,
      )
      check(
        'judge0 retry: recovers from transient 502 and returns accepted',
        postCount === 2 && result.verdict === 'accepted',
        `posts=${postCount} verdict=${result.verdict}`,
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

function testContestStandings() {
  console.log('--- contest standings (Prompt 5, judge-side mirror) ---')
  // Same fixture as scripts/verify-contests-local.ts section (h): the
  // judge function's buildStandingsRows must produce the same rows as
  // the client-side engine in src/lib/scoring.ts.
  const HOUR = 3_600_000
  const P5 = Date.UTC(2026, 11, 3, 4, 0, 0)
  const P5_END = P5 + 2 * HOUR
  const problems = [
    { problemId: 'p1', letter: 'A', points: 100 },
    { problemId: 'p2', letter: 'B', points: 200 },
  ]
  const participants = [
    { userId: 'u1', displayName: 'Alice' },
    { userId: 'u2', displayName: 'Bob' },
    { userId: 'u3', displayName: 'Carol' },
    { userId: 'u4', displayName: 'Dave' },
  ]
  const submissions = [
    { userId: 'u1', problemId: 'p1', status: 'wrong-answer', createdAtMs: P5 + 5 * 60_000 },
    { userId: 'u1', problemId: 'p1', status: 'accepted', createdAtMs: P5 + 10 * 60_000 },
    { userId: 'u1', problemId: 'p2', status: 'accepted', createdAtMs: P5 + 20 * 60_000 },
    { userId: 'u2', problemId: 'p1', status: 'compilation-error', createdAtMs: P5 + 3 * 60_000 },
    { userId: 'u2', problemId: 'p1', status: 'accepted', createdAtMs: P5 + 8 * 60_000 },
    { userId: 'u3', problemId: 'p1', status: 'wrong-answer', createdAtMs: P5 + 15 * 60_000 },
    { userId: 'u4', problemId: 'p1', status: 'accepted', createdAtMs: P5 - 5 * 60_000 },
    { userId: 'u4', problemId: 'p2', status: 'wrong-answer', createdAtMs: P5 + 30 * 60_000 },
    { userId: 'u4', problemId: 'p2', status: 'accepted', createdAtMs: P5 + 40 * 60_000 },
    { userId: 'u9', problemId: 'p1', status: 'accepted', createdAtMs: P5 + 12 * 60_000 },
  ]
  const config = {
    type: 'icpc' as const,
    penaltyPerWrongMinutes: 20,
    compileErrorCountsAsPenalty: false,
  }
  const rows = buildStandingsRows({
    problems,
    participants,
    submissions,
    startMs: P5,
    endMs: P5_END,
    config,
  })
  const rowOf = (userId: string) => rows.find((r) => r.userId === userId)
  check(
    'standings (judge): Alice 2 solved, penalty 50',
    rowOf('u1')?.solvedCount === 2 && rowOf('u1')?.penaltyMinutes === 50,
    JSON.stringify({ solved: rowOf('u1')?.solvedCount, penalty: rowOf('u1')?.penaltyMinutes }),
  )
  check(
    'standings (judge): Bob penalty 8 — compilation error adds none',
    rowOf('u2')?.penaltyMinutes === 8,
  )
  check(
    'standings (judge): ranking Alice > Bob > Dave > Carol',
    rows.map((r) => r.userId).join(',') === 'u1,u2,u4,u3',
    rows.map((r) => `${r.displayName}:${r.solvedCount}/${r.penaltyMinutes}`).join(', '),
  )
  check(
    'standings (judge): non-participant never gets a row',
    rows.length === 4 && rowOf('u9') === undefined,
  )
  check(
    'standings (judge): Alice A cell solved, 1 attempt, 1 wrong before AC, 10m',
    (() => {
      const cell = rowOf('u1')?.problems.p1
      return (
        cell?.status === 'solved' &&
        cell?.attempts === 1 &&
        cell?.wrongBeforeAc === 1 &&
        cell?.acMinutes === 10
      )
    })(),
  )
  const pointsRows = buildStandingsRows({
    problems,
    participants,
    submissions,
    startMs: P5,
    endMs: P5_END,
    config: { ...config, type: 'points' },
  })
  check(
    'standings (judge): points mode ranks Alice 300 > Dave 200 > Bob 100',
    pointsRows.map((r) => r.userId).join(',') === 'u1,u4,u2,u3',
  )

  // Contest-submission gate.
  const gate = (
    contest: Parameters<typeof validateContestSubmission>[0]['contest'],
    problemId: string,
    participantExists: boolean,
    nowMs: number,
  ) => validateContestSubmission({ contest, problemId, participantExists, nowMs })
  const liveContest = { problemIds: ['p1', 'p2'], startMs: P5, endMs: P5_END }
  check('gate: missing contest → 404', gate(null, 'p1', true, P5 + 60_000)?.status === 404)
  check(
    'gate: problem not in contest → 400',
    gate(liveContest, 'p9', true, P5 + 60_000)?.status === 400,
  )
  check(
    'gate: before start → 403',
    gate(liveContest, 'p1', true, P5 - 1000)?.status === 403,
  )
  check(
    'gate: after end → 410',
    gate(liveContest, 'p1', true, P5_END)?.status === 410,
  )
  check(
    'gate: not registered → 403',
    gate(liveContest, 'p1', false, P5 + 60_000)?.status === 403,
  )
  check(
    'gate: running + registered + problem in contest → allowed',
    gate(liveContest, 'p1', true, P5 + 60_000) === null,
  )
  check(
    'gate: one millisecond before end is still allowed',
    gate(liveContest, 'p1', true, P5_END - 1) === null,
  )
}

async function main() {
  testOfflineVerifier()
  testVerdictMapping()
  testSubmitPayloadShape()
  testServerConfigResolution()
  await testJudgeSecurityEndToEnd()
  testContestStandings()
  await testJudge0()

  console.log(`\n${passed}/${passed + failed} checks passed`)
  if (failed > 0) console.log('Failed:', failures.join(', '))
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('Verification failed:', error)
  process.exit(1)
})
