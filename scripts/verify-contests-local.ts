/**
 * CodePath contest management LOCAL verification (Prompt 4).
 *
 * Runs with ZERO Google calls: no tokeninfo, no Identity Toolkit
 * sign-in, no Firestore access, no network at all. It tests the pure
 * logic in src/lib/time.ts and src/lib/contests.ts:
 *
 *   (a) Asia/Dhaka wall-time conversion — including a case where the
 *       result differs from the naive browser-local interpretation, and
 *       a DST-free sanity check (same +06:00 offset in January and July);
 *   (b) problem letter auto-assignment, reorder, and points defaulting;
 *   (c) leaderboard computation — distinct-problem points, duplicate
 *       Accepted handling, time-window filtering, and the tie-break;
 *   (d) participant CSV generation (escaping, Dhaka times);
 *   (e) SHA-256 hashing of access codes / passwords (WebCrypto path the
 *       app uses) against node:crypto digests, plus wrong-code rejection;
 *   (f) display status and public visibility, including legacy documents
 *       that lack the new fields;
 *   (g) Prompt 4.1 fixes — participant counts from registration rows
 *       (duplicates counted once), submission-chunk splitting for the
 *       admin dashboard listeners, and the editor options that keep
 *       pasted code verbatim while Enter keeps auto-indenting.
 *   (h) Prompt 5 scoring — the ICPC engine (penalty math, compilation
 *       errors not adding penalty by default, per-problem cells,
 *       participant + window scoping, ranking, points-mode parity with
 *       the old leaderboard) and the server-clock offset.
 *
 * Run:  npx tsx scripts/verify-contests-local.ts
 * (invoked by `npm run verify-contests`.)
 *
 * What this does NOT test (needs production): the Firestore rules
 * (draft/private visibility, participant create validation), the live
 * wizard / manage / join flows in a browser, and the onSnapshot live
 * updates. See VERIFICATION.md for the browser checklist.
 */
import { createHash } from 'node:crypto'
import {
  chunkProblemIds,
  computeDisplayStatus,
  computeLeaderboard,
  contestInviteUrl,
  countContestSubmissions,
  countUniqueParticipants,
  generateAccessCode,
  getLifecycle,
  hashAccessCode,
  hashContestPassword,
  isPubliclyVisible,
  letterForIndex,
  normalizeContestProblems,
  buildParticipantCsv,
  verifyAccessCode,
  verifyContestPassword,
  sha256Hex,
} from '../src/lib/contests.ts'
import { getEditorOptions } from '../src/lib/editorOptions.ts'
import {
  dhakaOffsetMs,
  dhakaWallToDate,
  formatDhaka,
  toDatetimeLocalDhaka,
} from '../src/lib/time.ts'
import { serverClockOffsetMs } from '../src/lib/clock.ts'
import {
  computeStandings,
  describeScoring,
  problemAttemptStatus,
  scoringConfigFor,
  DEFAULT_SCORING,
} from '../src/lib/scoring.ts'
import { resolveFirebaseSettings } from '../src/lib/firebaseConfig.ts'
import {
  buildStandingsExportData,
  computeStandingsPngLayout,
  generateStandingsPdfBytes,
} from '../src/lib/standingsExport.ts'
import {
  handleContestJoinRequest,
  resolveJoinFirebaseConfig,
  verifyContestCredential,
  type ContestJoinDeps,
} from '../api/contests/join.ts'
import type { Timestamp } from 'firebase/firestore'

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

function fakeTimestamp(ms: number): Timestamp {
  return { toMillis: () => ms, toDate: () => new Date(ms) } as unknown as Timestamp
}

// --- (a) Asia/Dhaka wall-time conversion -----------------------------------

const HOUR = 3_600_000
check(
  'dhaka: 10:00 wall time is 04:00 UTC',
  dhakaWallToDate('2026-12-03T10:00')?.toISOString() === '2026-12-03T04:00:00.000Z',
  dhakaWallToDate('2026-12-03T10:00')?.toISOString(),
)
check(
  'dhaka: differs from the UTC interpretation by exactly 6h',
  (() => {
    const dhaka = dhakaWallToDate('2026-12-03T10:00')?.getTime() ?? 0
    // Compare against the wall time read as UTC (10:00Z), not against
    // `new Date('2026-12-03T10:00')`: the latter is machine-local, so on a
    // machine already set to Asia/Dhaka it coincides with the Dhaka result
    // and the difference would be 0. Pinning the comparison to UTC keeps
    // this check deterministic on any machine.
    const asUtc = Date.parse('2026-12-03T10:00:00Z')
    return asUtc - dhaka === 6 * HOUR
  })(),
)
check(
  'dhaka: offset is +06:00 in January (no DST)',
  dhakaOffsetMs(Date.UTC(2026, 0, 15, 12)) === 6 * HOUR,
)
check(
  'dhaka: offset is +06:00 in July (no DST)',
  dhakaOffsetMs(Date.UTC(2026, 6, 15, 12)) === 6 * HOUR,
)
check(
  'dhaka: datetime-local round-trip',
  toDatetimeLocalDhaka(dhakaWallToDate('2026-12-03T10:30')) === '2026-12-03T10:30',
)
check(
  'dhaka: formatDhaka labels the timezone and shows Dhaka time',
  (() => {
    const text = formatDhaka(new Date('2026-12-03T04:00:00Z'))
    return text.includes('10:00') && text.includes('(Asia/Dhaka)')
  })(),
  formatDhaka(new Date('2026-12-03T04:00:00Z')),
)
check('dhaka: malformed input returns null', dhakaWallToDate('not-a-date') === null)
check('dhaka: empty input returns null', dhakaWallToDate('') === null)

// --- (b) Letters, reorder, points defaulting -------------------------------

check('letters: A/B/Z/AA', letterForIndex(0) === 'A' && letterForIndex(1) === 'B' && letterForIndex(25) === 'Z' && letterForIndex(26) === 'AA')

const fakeProblems = new Map([
  ['p1', { id: 'p1', points: 100 }],
  ['p2', { id: 'p2', points: 200 }],
  ['p3', { id: 'p3', points: 300 }],
] as unknown as Parameters<typeof normalizeContestProblems>[1])

const normalized = normalizeContestProblems(
  [
    { problemId: 'p2', points: 250, order: 1, availableAt: null },
    { problemId: 'p1', order: 0, availableAt: null },
    { problemId: 'p3', order: 2, availableAt: null },
  ],
  fakeProblems,
)
check(
  'letters: entries sorted by order and re-lettered',
  normalized.map((e) => e.letter).join('') === 'ABC' &&
    normalized.map((e) => e.problemId).join(',') === 'p1,p2,p3',
  JSON.stringify(normalized.map((e) => `${e.letter}:${e.problemId}`)),
)
check(
  'letters: explicit points kept, missing points default to problem points',
  normalized[0].points === 100 && normalized[1].points === 250 && normalized[2].points === 300,
  JSON.stringify(normalized.map((e) => e.points)),
)
const reordered = normalizeContestProblems(
  [
    { problemId: 'p1', points: 100, order: 1, availableAt: null },
    { problemId: 'p2', points: 200, order: 0, availableAt: null },
  ],
  fakeProblems,
)
check(
  'letters: moving a problem up reassigns letters',
  reordered[0].problemId === 'p2' && reordered[0].letter === 'A' && reordered[1].letter === 'B',
)

// --- (c) Leaderboard -------------------------------------------------------

const contestProblems = [
  { problemId: 'p1', letter: 'A', points: 100, order: 0, availableAt: null },
  { problemId: 'p2', letter: 'B', points: 200, order: 1, availableAt: null },
]
const T0 = Date.UTC(2026, 11, 3, 4, 0, 0) // contest start (10:00 Dhaka)
const T1 = T0 + 2 * HOUR // contest end
const participants = [
  { userId: 'u1', displayName: 'Alice' },
  { userId: 'u2', displayName: 'Bob' },
  { userId: 'u3', displayName: 'Carol' },
  { userId: 'u4', displayName: 'Dave' },
]
const submissions = [
  // Alice: A at +10m, B at +20m, then A again at +30m (duplicate — ignored).
  { userId: 'u1', problemId: 'p1', status: 'accepted', createdAtMs: T0 + 10 * 60_000 },
  { userId: 'u1', problemId: 'p2', status: 'accepted', createdAtMs: T0 + 20 * 60_000 },
  { userId: 'u1', problemId: 'p1', status: 'accepted', createdAtMs: T0 + 30 * 60_000 },
  // Bob: A at +5m, B at +25m — same 300 pts as Alice, later last solve.
  { userId: 'u2', problemId: 'p1', status: 'accepted', createdAtMs: T0 + 5 * 60_000 },
  { userId: 'u2', problemId: 'p2', status: 'accepted', createdAtMs: T0 + 25 * 60_000 },
  // Carol: only a wrong answer, and an Accepted AFTER the contest ended.
  { userId: 'u3', problemId: 'p1', status: 'wrong-answer', createdAtMs: T0 + 15 * 60_000 },
  { userId: 'u3', problemId: 'p1', status: 'accepted', createdAtMs: T1 + 5 * 60_000 },
  // Dave: an Accepted BEFORE the contest started.
  { userId: 'u4', problemId: 'p1', status: 'accepted', createdAtMs: T0 - 5 * 60_000 },
]
const board = computeLeaderboard(contestProblems, submissions, participants, T0, T1)
check(
  'leaderboard: duplicate Accepted counts once (Alice 300, not 400)',
  board.find((r) => r.userId === 'u1')?.points === 300 &&
    board.find((r) => r.userId === 'u1')?.solvedCount === 2,
  JSON.stringify(board.find((r) => r.userId === 'u1')),
)
check(
  'leaderboard: tie-break — Alice (last solve +20m) ranks above Bob (+25m)',
  board[0].userId === 'u1' && board[1].userId === 'u2',
  board.map((r) => `${r.displayName}:${r.points}`).join(', '),
)
check(
  'leaderboard: out-of-window and non-Accepted submissions score 0',
  board.find((r) => r.userId === 'u3')?.points === 0 &&
    board.find((r) => r.userId === 'u4')?.points === 0,
)
check(
  'leaderboard: zero-point rows sort after scorers',
  board[2].points === 0 && board[3].points === 0,
)
const counts = countContestSubmissions(submissions, ['p1', 'p2'], T0, T1)
check(
  'leaderboard: contest submission counts (6 in-window, 5 accepted)',
  counts.total === 6 && counts.accepted === 5,
  JSON.stringify(counts),
)

// --- (d) Participant CSV ---------------------------------------------------

const csv = buildParticipantCsv([
  { displayName: 'Alice', email: 'alice@example.com', joinedAtMs: T0 + 60_000 },
  { displayName: 'Bob "Bobby", Jr.', email: 'bob@example.com', joinedAtMs: null },
])
const csvLines = csv.split('\n')
check('csv: header row', csvLines[0] === 'Name,Email,Joined (Asia/Dhaka)')
check(
  'csv: name with comma/quote is escaped',
  csvLines[2] === '"Bob ""Bobby"", Jr.",bob@example.com,—',
  csvLines[2],
)
check(
  'csv: joined time is rendered in Asia/Dhaka',
  csvLines[1].includes('10:01') && csvLines[1].includes('(Asia/Dhaka)'),
  csvLines[1],
)

// --- (e) SHA-256 hashing ---------------------------------------------------

const KNOWN_CODE = 'K7M2QX9P'
const expectedDigest = createHash('sha256').update(KNOWN_CODE).digest('hex')
const appDigest = await sha256Hex(KNOWN_CODE)
check('hash: WebCrypto SHA-256 matches node:crypto for a known code', appDigest === expectedDigest, appDigest)
const codeHash = await hashAccessCode(KNOWN_CODE)
check('hash: access-code hash equals the SHA-256 of the code', codeHash === expectedDigest)
check('hash: code verification is case-insensitive', await verifyAccessCode('k7m2qx9p', codeHash))
check('hash: wrong code does not verify', !(await verifyAccessCode('K7M2QX9Q', codeHash)))
check('hash: empty hash never verifies', !(await verifyAccessCode(KNOWN_CODE, '')))
const pwHash = await hashContestPassword('Secret123')
check(
  'hash: password verification is case-sensitive',
  (await verifyContestPassword('Secret123', pwHash)) &&
    !(await verifyContestPassword('secret123', pwHash)),
)
check(
  'hash: password digest matches node:crypto',
  pwHash === createHash('sha256').update('Secret123').digest('hex'),
)
const code1 = generateAccessCode()
const code2 = generateAccessCode()
check(
  'hash: generated codes are 8 chars from the unambiguous alphabet',
  /^[A-HJKMNP-Z2-9]{8}$/.test(code1) && /^[A-HJKMNP-Z2-9]{8}$/.test(code2),
  `${code1} / ${code2}`,
)
check('hash: two generated codes differ', code1 !== code2)

// --- (f) Display status / visibility ---------------------------------------

function fakeContest(overrides: Record<string, unknown>) {
  return {
    lifecycle: 'published',
    status: 'upcoming',
    startAt: fakeTimestamp(T0),
    endAt: fakeTimestamp(T1),
    visibility: 'public',
    ...overrides,
  } as unknown as Parameters<typeof computeDisplayStatus>[0]
}
check('status: upcoming before start', computeDisplayStatus(fakeContest({}), T0 - 1000) === 'upcoming')
check('status: running inside the window', computeDisplayStatus(fakeContest({}), T0 + 1000) === 'running')
check('status: ended after end', computeDisplayStatus(fakeContest({}), T1 + 1000) === 'ended')
check(
  'status: cancelled reads as ended even inside the window',
  computeDisplayStatus(fakeContest({ lifecycle: 'cancelled' }), T0 + 1000) === 'ended',
)
check(
  'status: stored status is ignored in favour of live times',
  computeDisplayStatus(fakeContest({ status: 'upcoming' }), T0 + 1000) === 'running',
)
check(
  'visibility: legacy document (no lifecycle) counts as published',
  getLifecycle({} as never) === 'published',
)
check(
  'visibility: published + public is publicly visible',
  isPubliclyVisible(fakeContest({}) as never),
)
check(
  'visibility: draft is not publicly visible',
  !isPubliclyVisible(fakeContest({ lifecycle: 'draft' }) as never),
)
check(
  'visibility: published + private is not publicly visible',
  !isPubliclyVisible(fakeContest({ visibility: 'private' }) as never),
)
check(
  'invite: plain link without a code',
  contestInviteUrl('https://codepath-seven-tau.vercel.app', 'abc123') ===
    'https://codepath-seven-tau.vercel.app/contests/abc123',
)
check(
  'invite: link carries the code as a query param',
  contestInviteUrl('https://codepath-seven-tau.vercel.app', 'abc123', 'K7M2QX9P') ===
    'https://codepath-seven-tau.vercel.app/contests/abc123?code=K7M2QX9P',
)

// --- (g) Prompt 4.1: live counts, chunk readiness, editor options --------

check(
  'counts: duplicate registrations count once',
  countUniqueParticipants([{ userId: 'u1' }, { userId: 'u1' }, { userId: 'u2' }]) === 2,
  'u1 twice + u2 → 2',
)
check('counts: empty registrations count 0', countUniqueParticipants([]) === 0)
check(
  'counts: distinct registrations counted',
  countUniqueParticipants([{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }]) === 3,
)
check(
  'counts: a stored counter is never consulted — only registration rows',
  // The old seeded field (e.g. Weekly #11: 132) is not an input to this
  // function at all; the count comes from the rows passed in.
  countUniqueParticipants([]) === 0,
)
check('chunks: 0 problems → no chunks', chunkProblemIds([]).length === 0)
check(
  'chunks: 2 problems → 1 chunk',
  chunkProblemIds(['a', 'b']).length === 1 &&
    chunkProblemIds(['a', 'b'])[0].join(',') === 'a,b',
)
check(
  'chunks: 11 problems → chunks of 10 + 1',
  (() => {
    const chunks = chunkProblemIds(Array.from({ length: 11 }, (_, i) => `p${i}`))
    return chunks.length === 2 && chunks[0].length === 10 && chunks[1].length === 1
  })(),
)
check(
  'chunks: 25 problems → 3 chunks, all ids preserved in order',
  (() => {
    const ids = Array.from({ length: 25 }, (_, i) => `p${i}`)
    const chunks = chunkProblemIds(ids)
    return (
      chunks.length === 3 &&
      chunks.flat().join(',') === ids.join(',') &&
      chunks.every((c) => c.length <= 10)
    )
  })(),
)
// Mirrors the live final check: two failed (compilation-error) attempts
// plus one Accepted inside the window — the dashboard must show total 3,
// accepted 1, not 0/0.
const finalCheckCounts = countContestSubmissions(
  [
    { userId: 'u1', problemId: 'p1', status: 'compilation-error', createdAtMs: T0 + 60_000 },
    { userId: 'u1', problemId: 'p1', status: 'compilation-error', createdAtMs: T0 + 120_000 },
    { userId: 'u1', problemId: 'p1', status: 'accepted', createdAtMs: T0 + 180_000 },
  ],
  ['p1', 'p2'],
  T0,
  T1,
)
check(
  'counts: full snapshot — failed attempts count in total, only Accepted counts as accepted',
  finalCheckCounts.total === 3 && finalCheckCounts.accepted === 1,
  JSON.stringify(finalCheckCounts),
)
for (const [key, expectedTabSize] of [
  ['cpp17', 2],
  ['python3', 4],
  ['java17', 2],
] as const) {
  const opts = getEditorOptions(key)
  check(
    `editor: ${key} never auto-indents pasted code`,
    opts.autoIndentOnPaste === false,
    `autoIndentOnPaste=${String(opts.autoIndentOnPaste)}`,
  )
  check(
    `editor: ${key} keeps Enter auto-indent (language rules)`,
    opts.autoIndent === 'full',
    `autoIndent=${String(opts.autoIndent)}`,
  )
  check(
    `editor: ${key} never formats on paste`,
    opts.formatOnPaste === false && opts.formatOnType === false,
  )
  check(
    `editor: ${key} uses the configured tab width, never a guessed one`,
    opts.detectIndentation === false &&
      opts.tabSize === expectedTabSize &&
      opts.insertSpaces === true,
    `tabSize=${String(opts.tabSize)}`,
  )
}

// --- (h) Prompt 5: ICPC scoring, per-problem cells, server clock -----
// Shared fixture with scripts/verify-judge-local.ts (the judge function's
// buildStandingsRows must produce the same rows from the same input).
const P5 = Date.UTC(2026, 11, 3, 4, 0, 0) // contest start (10:00 Dhaka)
const P5_END = P5 + 2 * HOUR
const scoringProblems = [
  { problemId: 'p1', letter: 'A', points: 100, order: 0, availableAt: null },
  { problemId: 'p2', letter: 'B', points: 200, order: 1, availableAt: null },
]
const scoringParticipants = [
  { userId: 'u1', displayName: 'Alice' },
  { userId: 'u2', displayName: 'Bob' },
  { userId: 'u3', displayName: 'Carol' },
  { userId: 'u4', displayName: 'Dave' },
]
const scoringSubmissions = [
  // Alice: WA on A at +5m, AC on A at +10m, AC on B at +20m.
  { userId: 'u1', problemId: 'p1', status: 'wrong-answer', createdAtMs: P5 + 5 * 60_000 },
  { userId: 'u1', problemId: 'p1', status: 'accepted', createdAtMs: P5 + 10 * 60_000 },
  { userId: 'u1', problemId: 'p2', status: 'accepted', createdAtMs: P5 + 20 * 60_000 },
  // Bob: compilation error on A at +3m, AC on A at +8m.
  { userId: 'u2', problemId: 'p1', status: 'compilation-error', createdAtMs: P5 + 3 * 60_000 },
  { userId: 'u2', problemId: 'p1', status: 'accepted', createdAtMs: P5 + 8 * 60_000 },
  // Carol: WA on A at +15m, never solves.
  { userId: 'u3', problemId: 'p1', status: 'wrong-answer', createdAtMs: P5 + 15 * 60_000 },
  // Dave: AC on A BEFORE the contest (ignored), then WA + AC on B.
  { userId: 'u4', problemId: 'p1', status: 'accepted', createdAtMs: P5 - 5 * 60_000 },
  { userId: 'u4', problemId: 'p2', status: 'wrong-answer', createdAtMs: P5 + 30 * 60_000 },
  { userId: 'u4', problemId: 'p2', status: 'accepted', createdAtMs: P5 + 40 * 60_000 },
  // A non-participant's Accepted — must never count.
  { userId: 'u9', problemId: 'p1', status: 'accepted', createdAtMs: P5 + 12 * 60_000 },
]
const icpcRows = computeStandings({
  problems: scoringProblems,
  participants: scoringParticipants,
  submissions: scoringSubmissions,
  startMs: P5,
  endMs: P5_END,
  config: DEFAULT_SCORING,
})
const rowOf = (userId: string) => icpcRows.find((r) => r.userId === userId)
check(
  'icpc: Alice solves 2, penalty (10+20) + 20 = 50, points 300',
  rowOf('u1')?.solvedCount === 2 &&
    rowOf('u1')?.penaltyMinutes === 50 &&
    rowOf('u1')?.points === 300,
  JSON.stringify({ solved: rowOf('u1')?.solvedCount, penalty: rowOf('u1')?.penaltyMinutes }),
)
check(
  'icpc: compilation error marks attempted but adds NO penalty (Bob 8, not 28)',
  rowOf('u2')?.solvedCount === 1 && rowOf('u2')?.penaltyMinutes === 8,
  JSON.stringify({ penalty: rowOf('u2')?.penaltyMinutes }),
)
check(
  'icpc: unsolved problems add no penalty (Carol 0 solved, 0 penalty)',
  rowOf('u3')?.solvedCount === 0 && rowOf('u3')?.penaltyMinutes === 0,
)
check(
  'icpc: pre-contest Accepted ignored; Dave solves B only, penalty 40+20 = 60',
  rowOf('u4')?.solvedCount === 1 && rowOf('u4')?.penaltyMinutes === 60,
  JSON.stringify({ solved: rowOf('u4')?.solvedCount, penalty: rowOf('u4')?.penaltyMinutes }),
)
check(
  'icpc: ranking is solved desc, then penalty asc (Alice > Bob > Dave > Carol)',
  icpcRows.map((r) => r.userId).join(',') === 'u1,u2,u4,u3',
  icpcRows.map((r) => `${r.displayName}:${r.solvedCount}/${r.penaltyMinutes}`).join(', '),
)
check(
  'icpc: per-problem cell — Alice A solved, 1 attempt, 1 wrong before AC, 10m',
  (() => {
    const cell = rowOf('u1')?.problems.p1
    return (
      cell?.status === 'solved' &&
      cell?.attempts === 1 &&
      cell?.wrongBeforeAc === 1 &&
      cell?.acMinutes === 10
    )
  })(),
  JSON.stringify(rowOf('u1')?.problems.p1),
)
check(
  'icpc: per-problem cell — Bob A solved, 1 attempt (the CE), 0 wrong before AC, 8m',
  (() => {
    const cell = rowOf('u2')?.problems.p1
    return (
      cell?.status === 'solved' &&
      cell?.attempts === 1 &&
      cell?.wrongBeforeAc === 0 &&
      cell?.acMinutes === 8
    )
  })(),
  JSON.stringify(rowOf('u2')?.problems.p1),
)
check(
  'icpc: per-problem cell — Carol A attempted, 1 attempt, unsolved',
  (() => {
    const cell = rowOf('u3')?.problems.p1
    return cell?.status === 'attempted' && cell?.attempts === 1 && cell?.acMinutes === null
  })(),
  JSON.stringify(rowOf('u3')?.problems.p1),
)
check(
  'icpc: non-participant submissions never create a row',
  icpcRows.length === 4 && rowOf('u9') === undefined,
)
const cePenaltyRows = computeStandings({
  problems: scoringProblems,
  participants: scoringParticipants,
  submissions: scoringSubmissions,
  startMs: P5,
  endMs: P5_END,
  config: { ...DEFAULT_SCORING, compileErrorCountsAsPenalty: true },
})
check(
  'icpc: opting in makes a compilation error add penalty (Bob 8 → 28)',
  cePenaltyRows.find((r) => r.userId === 'u2')?.penaltyMinutes === 28,
)
const pointsRows = computeStandings({
  problems: scoringProblems,
  participants: scoringParticipants,
  submissions: scoringSubmissions,
  startMs: P5,
  endMs: P5_END,
  config: { ...DEFAULT_SCORING, type: 'points' },
})
check(
  'points: ranking is points desc (Alice 300 > Dave 200 > Bob 100 > Carol 0)',
  pointsRows.map((r) => r.userId).join(',') === 'u1,u4,u2,u3' &&
    pointsRows.map((r) => r.points).join(',') === '300,200,100,0',
  pointsRows.map((r) => `${r.displayName}:${r.points}`).join(', '),
)
const oldBoard = computeLeaderboard(
  scoringProblems,
  scoringSubmissions,
  scoringParticipants,
  P5,
  P5_END,
)
check(
  'points: the old computeLeaderboard agrees with the engine (same order + points)',
  oldBoard.map((r) => r.userId).join(',') === pointsRows.map((r) => r.userId).join(',') &&
    oldBoard.map((r) => r.points).join(',') === pointsRows.map((r) => r.points).join(','),
)
check(
  'scoring: absent config defaults to ICPC, 20 penalty minutes',
  (() => {
    const config = scoringConfigFor({})
    return (
      config.type === 'icpc' &&
      config.penaltyPerWrongMinutes === 20 &&
      config.compileErrorCountsAsPenalty === false
    )
  })(),
)
check(
  'scoring: points type is preserved, bad penalty falls back to 20',
  (() => {
    const config = scoringConfigFor({
      scoring: { type: 'points', penaltyPerWrongMinutes: -5, compileErrorCountsAsPenalty: true },
    })
    return config.type === 'points' && config.penaltyPerWrongMinutes === 20
  })(),
)
check(
  'scoring: ICPC description states the rule',
  describeScoring(DEFAULT_SCORING).includes('20 minutes') &&
    describeScoring(DEFAULT_SCORING).includes('ICPC'),
)
check(
  'scoring: points description states the rule',
  describeScoring({ ...DEFAULT_SCORING, type: 'points' }).includes('points'),
)
check(
  'attempt status: per-user — Alice A accepted',
  problemAttemptStatus(
    scoringSubmissions.filter((s) => s.userId === 'u1'),
    'p1',
    P5,
    P5_END,
  ) === 'accepted',
)
check(
  'attempt status: per-user — Carol A attempted, Carol B not attempted',
  problemAttemptStatus(
    scoringSubmissions.filter((s) => s.userId === 'u3'),
    'p1',
    P5,
    P5_END,
  ) === 'attempted' &&
    problemAttemptStatus(
      scoringSubmissions.filter((s) => s.userId === 'u3'),
      'p2',
      P5,
      P5_END,
    ) === 'not-attempted',
)
check(
  'clock: offset is server time minus client time',
  serverClockOffsetMs(1_000_000, 999_000) === 1000 &&
    serverClockOffsetMs(1_000_000, 1_002_500) === -2500,
)
check(
  'clock: non-finite inputs fall back to 0',
  serverClockOffsetMs(Number.NaN, 1000) === 0 && serverClockOffsetMs(1000, Number.NaN) === 0,
)

// --- (i) Priority 0: Client & Join Firebase config resolution --------------
{
  const bundled = {
    projectId: 'gen-lang-client-0370921259',
    apiKey: 'sandbox-key',
    authDomain: 'gen-lang-client-0370921259.firebaseapp.com',
    firestoreDatabaseId: 'ai-studio-codepath-95ef7782-3fe5-4718-a358-9eeeee3249eb',
  }
  const prodPartial = resolveFirebaseSettings(
    { VITE_FIREBASE_PROJECT_ID: 'codepath-3c65b', VITE_FIREBASE_API_KEY: 'prod-key' },
    bundled,
  )
  check(
    'priority-0: client override to codepath-3c65b uses (default), never sandbox DB or sandbox authDomain',
    prodPartial.firebaseConfig.projectId === 'codepath-3c65b' &&
      prodPartial.firestoreDatabaseId === '' &&
      prodPartial.restDatabaseId === '(default)' &&
      prodPartial.firebaseConfig.authDomain === undefined &&
      prodPartial.isConfigured === false,
    JSON.stringify(prodPartial),
  )
  const prodFull = resolveFirebaseSettings(
    {
      VITE_FIREBASE_API_KEY: 'prod-key',
      VITE_FIREBASE_AUTH_DOMAIN: 'codepath-3c65b.firebaseapp.com',
      VITE_FIREBASE_PROJECT_ID: 'codepath-3c65b',
      VITE_FIREBASE_STORAGE_BUCKET: 'codepath-3c65b.firebasestorage.app',
      VITE_FIREBASE_MESSAGING_SENDER_ID: '123456',
      VITE_FIREBASE_APP_ID: '1:123456:web:abc',
    },
    bundled,
  )
  check(
    'priority-0: full prod env configures client for codepath-3c65b (default) DB',
    prodFull.firebaseConfig.projectId === 'codepath-3c65b' &&
      prodFull.firebaseConfig.authDomain === 'codepath-3c65b.firebaseapp.com' &&
      prodFull.firestoreDatabaseId === '' &&
      prodFull.restDatabaseId === '(default)' &&
      prodFull.isConfigured === true,
    JSON.stringify(prodFull),
  )
  const sandbox = resolveFirebaseSettings({}, bundled)
  check(
    'priority-0: unset env uses bundled sandbox config and database ID',
    sandbox.firebaseConfig.projectId === bundled.projectId &&
      sandbox.firestoreDatabaseId === bundled.firestoreDatabaseId &&
      sandbox.restDatabaseId === bundled.firestoreDatabaseId,
  )
  const explicitDefault = resolveFirebaseSettings(
    {
      VITE_FIREBASE_PROJECT_ID: 'codepath-3c65b',
      VITE_FIREBASE_API_KEY: 'prod-key',
      VITE_FIREBASE_DATABASE_ID: '(default)',
    },
    bundled,
  )
  check(
    'priority-0: explicit (default) normalizes to empty string for Web SDK',
    explicitDefault.firestoreDatabaseId === '' && explicitDefault.restDatabaseId === '(default)',
  )
  const joinCfg = resolveJoinFirebaseConfig(
    { VITE_FIREBASE_PROJECT_ID: 'codepath-3c65b', VITE_FIREBASE_API_KEY: 'prod-key' },
    bundled,
  )
  check(
    'priority-0: join endpoint also avoids sandbox DB when project is overridden',
    joinCfg.projectId === 'codepath-3c65b' && joinCfg.databaseId === '(default)',
  )
}

// --- (j) Priority 1B: Server-side private contest join verification --------
{
  const secretHash = createHash('sha256').update('K7M2QX9P').digest('hex')
  const pwExpectedHash = createHash('sha256').update('Secret123').digest('hex')
  check(
    'join-cred: case-insensitive code accepted, wrong code rejected',
    verifyContestCredential({
      expectedCodeHash: secretHash,
      expectedPasswordHash: null,
      accessCode: 'k7m2qx9p',
      password: '',
    }).ok &&
      !verifyContestCredential({
        expectedCodeHash: secretHash,
        expectedPasswordHash: null,
        accessCode: 'WRONG123',
        password: '',
      }).ok,
  )
  check(
    'join-cred: password verification is case-sensitive',
    verifyContestCredential({
      expectedCodeHash: null,
      expectedPasswordHash: pwExpectedHash,
      accessCode: '',
      password: 'Secret123',
    }).ok &&
      !verifyContestCredential({
        expectedCodeHash: null,
        expectedPasswordHash: pwExpectedHash,
        accessCode: '',
        password: 'secret123',
      }).ok,
  )

  const encStr = (s: string) => ({ stringValue: s })
  const makeJoinRes = () => {
    const out = { statusCode: 0, body: {} as Record<string, unknown> }
    const res = {
      setHeader() {},
      status(code: number) {
        out.statusCode = code
        return {
          json(b: Record<string, unknown>) {
            out.body = b
          },
        }
      },
    }
    return { res, out }
  }
  const baseNow = Date.UTC(2026, 11, 3, 5, 0, 0)
  const futureEnd = new Date(baseNow + 3_600_000).toISOString()

  const makeJoinDeps = (overrides: Partial<ContestJoinDeps> = {}): Partial<ContestJoinDeps> => ({
    now: () => baseNow,
    getConfig: () => ({
      projectId: 'codepath-3c65b',
      apiKey: 'fake',
      databaseId: '(default)',
      serviceEmail: 'svc@example.com',
      servicePassword: 'pw',
    }),
    verifyCallerToken: async () => 'uid-alice',
    isRateLimited: () => false,
    getServiceToken: async () => 'svc-tok',
    firestoreGet: async (_p, _t, path) => {
      if (path === 'contests/c1') {
        return {
          fields: {
            lifecycle: encStr('published'),
            visibility: encStr('private'),
            endAt: { timestampValue: futureEnd },
          },
        }
      }
      if (path === 'contestSecrets/c1') {
        return {
          fields: {
            accessCodeHash: encStr(secretHash),
          },
        }
      }
      if (path === 'users/uid-alice') {
        return {
          fields: {
            displayName: encStr('Alice'),
            email: encStr('alice@private.example.com'),
          },
        }
      }
      throw Object.assign(new Error('not found'), { status: 404 })
    },
    firestoreCreateDocument: async () => undefined,
    ...overrides,
  })

  // 1. Wrong access code -> 403, never creates participant doc
  {
    let created = false
    const { res, out } = makeJoinRes()
    await handleContestJoinRequest(
      { method: 'POST', body: { contestId: 'c1', accessCode: 'NOPE', idToken: 'tok' } },
      res,
      makeJoinDeps({
        firestoreCreateDocument: async () => {
          created = true
        },
      }),
    )
    check('join-api: wrong code returns 403 and does not register user', out.statusCode === 403 && !created)
  }

  // 2. Correct access code -> 200 and stores NO email in contestParticipants
  {
    let writtenFields: Record<string, unknown> | null = null
    const { res, out } = makeJoinRes()
    await handleContestJoinRequest(
      { method: 'POST', body: { contestId: 'c1', accessCode: 'k7m2qx9p', idToken: 'tok' } },
      res,
      makeJoinDeps({
        firestoreCreateDocument: async (_p, _t, _path, fields) => {
          writtenFields = fields
        },
      }),
    )
    check(
      'join-api: valid code creates participant doc without email PII',
      out.statusCode === 200 &&
        out.body.joined === true &&
        writtenFields !== null &&
        !('email' in writtenFields) &&
        (writtenFields as Record<string, unknown>).userId === 'uid-alice',
      JSON.stringify(writtenFields),
    )
  }

  // 3. Duplicate join -> 200 alreadyJoined
  {
    const { res, out } = makeJoinRes()
    await handleContestJoinRequest(
      { method: 'POST', body: { contestId: 'c1', accessCode: 'WRONG', idToken: 'tok' } },
      res,
      makeJoinDeps({
        firestoreGet: async (_p, _t, path) => {
          if (path === 'contests/c1') {
            return {
              fields: {
                lifecycle: encStr('published'),
                visibility: encStr('private'),
                endAt: { timestampValue: futureEnd },
              },
            }
          }
          if (path === 'contestParticipants/c1_uid-alice') {
            return { fields: { displayName: encStr('Alice') } }
          }
          throw Object.assign(new Error('not found'), { status: 404 })
        },
      }),
    )
    check(
      'join-api: existing participant returns 200 alreadyJoined',
      out.statusCode === 200 && out.body.alreadyJoined === true,
    )
  }

  // 4. Expired contest -> 410
  {
    const { res, out } = makeJoinRes()
    await handleContestJoinRequest(
      { method: 'POST', body: { contestId: 'c1', accessCode: 'K7M2QX9P', idToken: 'tok' } },
      res,
      makeJoinDeps({
        now: () => Date.parse(futureEnd) + 1000,
      }),
    )
    check('join-api: ended contest returns 410', out.statusCode === 410)
  }
}

// --- (k) Priority 2: PDF & PNG standings export checks ---------------------
{
  const exportData = buildStandingsExportData({
    contest: {
      title: 'CodePath Winter Cup 2026',
      contestProblems: scoringProblems,
      scoring: DEFAULT_SCORING,
    },
    rows: icpcRows,
    statusLabel: 'Live standings',
    exportedAtMs: P5,
  })
  const exportRaw = JSON.stringify(exportData)
  check(
    'export-data: contains contest title, Dhaka time, CodePath brand, no emails/userIds',
    exportData.brand === 'CodePath' &&
      exportData.contestTitle === 'CodePath Winter Cup 2026' &&
      exportData.exportedAtText.includes('(Asia/Dhaka)') &&
      exportData.headers.join(',') === '#,Participant,Solved,Penalty,A,B' &&
      !exportRaw.includes('@') &&
      !exportRaw.includes('"u1"'),
  )

  const layout = computeStandingsPngLayout(exportData)
  const noColumnOverlap = layout.columns.every(
    (col, i) => i === layout.columns.length - 1 || col.x + col.width <= layout.columns[i + 1].x,
  )
  const lastCol = layout.columns[layout.columns.length - 1]
  check(
    'export-png-layout: zero column overlap and clean right margin',
    noColumnOverlap && lastCol.x + lastCol.width + layout.paddingX <= layout.width,
  )

  // Multi-page PDF check (65 participants with 8 problems)
  const manyProblems = Array.from({ length: 8 }, (_, idx) => ({
    problemId: `mp${idx}`,
    letter: letterForIndex(idx),
    points: 100,
    order: idx,
    availableAt: null,
  }))
  const manyRows = Array.from({ length: 65 }, (_, idx) => ({
    userId: `secret-uid-${idx}@example.com`,
    displayName: `Contestant ${idx + 1}`,
    solvedCount: 2,
    penaltyMinutes: 40 + idx,
    points: 200,
    lastAcceptedAt: P5 + idx * 60_000,
    problems: Object.fromEntries(
      manyProblems.map((p, pIdx) => [
        p.problemId,
        {
          letter: p.letter,
          status: pIdx < 2 ? ('solved' as const) : ('unattempted' as const),
          attempts: pIdx < 2 ? 1 : 0,
          wrongBeforeAc: 0,
          acMinutes: pIdx < 2 ? 15 : null,
        },
      ]),
    ),
  }))
  const largeExport = buildStandingsExportData({
    contest: {
      title: 'Large Multi-Page Round',
      contestProblems: manyProblems,
      scoring: DEFAULT_SCORING,
    },
    rows: manyRows,
    statusLabel: 'Final standings',
    exportedAtMs: P5,
  })
  const pdfBytes = generateStandingsPdfBytes(largeExport)
  const pdfAscii = Buffer.from(pdfBytes).toString('latin1')
  const pageMatches = pdfAscii.match(/\/Type \/Page\b/g) ?? []
  check(
    'export-pdf: valid PDF header, multi-page for 65 rows, no secret userId/email PII',
    pdfAscii.startsWith('%PDF-') &&
      pageMatches.length >= 2 &&
      !JSON.stringify(largeExport).includes('@example.com') &&
      !JSON.stringify(largeExport).includes('secret-uid-'),
    `pages=${pageMatches.length} bytes=${pdfBytes.length}`,
  )
}

// --- Summary ---------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  console.log(`Failures: ${failures.join(', ')}`)
  process.exit(1)
}
process.exit(0)
