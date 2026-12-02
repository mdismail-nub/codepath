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
import {
  buildSubmitPayload,
  judge0ToVerdict,
  LANGUAGES,
  outputsMatch,
  runOneCaseJudge0,
  verifyJwtWithJwks,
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
    compileOutput: '',
    stderr: '',
    caseResults: [
      {
        verdict: 'wrong-answer',
        timeMs: 42,
        memoryKb: 5120,
        // A case whose stdout would leak the hidden input's answer if copied.
        stdout: `program printed the answer for hidden input ${hiddenInput}: ${hiddenOutput}`,
        stderr: '',
        compileOutput: '',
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
  check(
    'submit payload: per-case entries have no stdout field',
    !('stdout' in (payload.cases as Array<Record<string, unknown>>)[0]),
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

async function main() {
  testOfflineVerifier()
  testVerdictMapping()
  testSubmitPayloadShape()
  await testJudge0()

  console.log(`\n${passed}/${passed + failed} checks passed`)
  if (failed > 0) console.log('Failed:', failures.join(', '))
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('Verification failed:', error)
  process.exit(1)
})
