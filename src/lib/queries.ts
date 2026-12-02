import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type DocumentData,
  type Unsubscribe,
} from 'firebase/firestore'
import { db } from './firebase'
import { letterForIndex } from './contests'
import type {
  Contest,
  ContestParticipant,
  ContestStandings,
  HiddenTestCase,
  Problem,
  ScoringConfig,
  StandingRow,
  Submission,
} from './types'

/**
 * Read helpers. Every statistic shown in the UI is computed from live
 * Firestore queries — nothing is hardcoded.
 *
 * Index note: queries deliberately avoid combining a `where()` on one field
 * with an `orderBy()` on another, so no composite indexes are required.
 * Sorting happens client-side instead.
 */

/** Maps a raw problem document to the Problem type, tolerating documents
 *  written before the problem-management phase (missing new fields). */
export function mapProblem(id: string, raw: DocumentData): Problem {
  const data = raw
  return {
    id,
    title: data.title ?? 'Untitled problem',
    slug: data.slug ?? id,
    problemCode: data.problemCode ?? id,
    difficulty: data.difficulty ?? 'Easy',
    tags: Array.isArray(data.tags) ? data.tags : [],
    description: data.description ?? '',
    inputFormat: data.inputFormat ?? '',
    outputFormat: data.outputFormat ?? '',
    constraints: data.constraints ?? '',
    sampleTestCases: Array.isArray(data.sampleTestCases) ? data.sampleTestCases : [],
    sampleTestCaseCount:
      typeof data.sampleTestCaseCount === 'number'
        ? data.sampleTestCaseCount
        : Array.isArray(data.sampleTestCases)
          ? data.sampleTestCases.length
          : 0,
    hiddenTestCaseCount:
      typeof data.hiddenTestCaseCount === 'number' ? data.hiddenTestCaseCount : 0,
    timeLimitMs: typeof data.timeLimitMs === 'number' ? data.timeLimitMs : 1000,
    memoryLimitMb: typeof data.memoryLimitMb === 'number' ? data.memoryLimitMb : 256,
    points: typeof data.points === 'number' ? data.points : 0,
    status: data.status ?? 'published',
    acceptanceRate: typeof data.acceptanceRate === 'number' ? data.acceptanceRate : 0,
    totalSubmissions: typeof data.totalSubmissions === 'number' ? data.totalSubmissions : 0,
    isDemo: data.isDemo === true,
    createdBy: data.createdBy ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  }
}

function byNewest(a: Problem, b: Problem): number {
  const aTime = a.createdAt?.toMillis() ?? 0
  const bTime = b.createdAt?.toMillis() ?? 0
  return bTime - aTime
}

export async function countDocuments(collectionName: string): Promise<number> {
  const snapshot = await getCountFromServer(collection(db, collectionName))
  return snapshot.data().count
}

/**
 * Published-problem count. The unfiltered count is denied for visitors by
 * the rules (drafts are not publicly readable), so the landing page counts
 * through the same status filter the public library query uses.
 */
export async function countPublishedProblems(): Promise<number> {
  const snapshot = await getCountFromServer(
    query(collection(db, 'problems'), where('status', '==', 'published')),
  )
  return snapshot.data().count
}

/**
 * Published problems only — the view every participant (and signed-out
 * visitor) is allowed to see. The status filter matches the Firestore rule
 * (`resource.data.status == 'published'`), so the query is permitted.
 */
export async function fetchProblems(): Promise<Problem[]> {
  const snapshot = await getDocs(
    query(collection(db, 'problems'), where('status', '==', 'published')),
  )
  return snapshot.docs.map((d) => mapProblem(d.id, d.data())).sort(byNewest)
}

/** Every problem regardless of status. Admins only — the rule rejects this
 *  query for anyone else. */
export async function fetchAllProblems(): Promise<Problem[]> {
  const snapshot = await getDocs(collection(db, 'problems'))
  return snapshot.docs.map((d) => mapProblem(d.id, d.data())).sort(byNewest)
}

/** Single problem by document id. Returns null when missing or unreadable
 *  (e.g. a participant opening a draft — the rule denies the read). */
export async function fetchProblemById(id: string): Promise<Problem | null> {
  const snapshot = await getDoc(doc(db, 'problems', id))
  if (!snapshot.exists()) return null
  return mapProblem(snapshot.id, snapshot.data())
}

/** Hidden test cases for one problem. Admins only — the rule denies this
 *  for participants, and the app never calls it for non-admins. */
export async function fetchHiddenTestCases(problemId: string): Promise<HiddenTestCase[]> {
  const snapshot = await getDocs(collection(db, 'problems', problemId, 'hiddenTestCases'))
  return snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<HiddenTestCase, 'id'>) }))
}

/** Which problems a user has solved (accepted submission) or attempted (any
 *  submission). Used for the solved-status column in the library. */
export async function fetchUserProblemProgress(userId: string): Promise<{
  solved: Set<string>
  attempted: Set<string>
}> {
  const snapshot = await getDocs(
    query(collection(db, 'submissions'), where('userId', '==', userId)),
  )
  const solved = new Set<string>()
  const attempted = new Set<string>()
  snapshot.docs.forEach((d) => {
    const data = d.data() as Submission
    attempted.add(data.problemId)
    if (data.status === 'accepted') solved.add(data.problemId)
  })
  return { solved, attempted }
}

/** A user's submissions for one specific problem (solved/attempted state on
 *  the detail page). */
export async function fetchUserProblemSubmissions(
  userId: string,
  problemId: string,
): Promise<Submission[]> {
  const snapshot = await getDocs(
    query(
      collection(db, 'submissions'),
      where('userId', '==', userId),
      where('problemId', '==', problemId),
    ),
  )
  return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as Submission)
}

/** Maps a raw contest document to the Contest type, tolerating documents
 *  written before the contest-management phase (missing lifecycle,
 *  visibility, registration deadline, and contestProblems fields). */
export function mapContest(id: string, raw: DocumentData): Contest {
  const problemIds: string[] = Array.isArray(raw.problemIds) ? raw.problemIds : []
  const rawEntries = Array.isArray(raw.contestProblems) ? raw.contestProblems : null
  const contestProblems =
    rawEntries !== null
      ? rawEntries
          .map((entry: DocumentData, index: number) => ({
            problemId: String(entry.problemId ?? ''),
            letter:
              typeof entry.letter === 'string' && entry.letter
                ? entry.letter
                : letterForIndex(index),
            points: typeof entry.points === 'number' ? entry.points : 0,
            order: typeof entry.order === 'number' ? entry.order : index,
            availableAt: entry.availableAt ?? null,
          }))
          .filter((entry: { problemId: string }) => entry.problemId.length > 0)
      : problemIds.map((problemId, index) => ({
          problemId,
          letter: letterForIndex(index),
          points: 0,
          order: index,
          availableAt: null,
        }))
  const scoringRaw: DocumentData | null =
    raw.scoring && typeof raw.scoring === 'object' ? raw.scoring : null
  const scoring: ScoringConfig | undefined = scoringRaw
    ? {
        type: scoringRaw.type === 'points' ? 'points' : 'icpc',
        penaltyPerWrongMinutes:
          typeof scoringRaw.penaltyPerWrongMinutes === 'number'
            ? scoringRaw.penaltyPerWrongMinutes
            : 20,
        compileErrorCountsAsPenalty: scoringRaw.compileErrorCountsAsPenalty === true,
      }
    : undefined
  return {
    id,
    title: raw.title ?? 'Untitled contest',
    description: raw.description ?? '',
    status: raw.status ?? 'upcoming',
    startAt: raw.startAt ?? null,
    endAt: raw.endAt ?? null,
    durationMinutes: typeof raw.durationMinutes === 'number' ? raw.durationMinutes : 0,
    problemIds,
    isDemo: raw.isDemo === true,
    createdAt: raw.createdAt ?? null,
    lifecycle: raw.lifecycle ?? 'published',
    visibility: raw.visibility ?? 'public',
    registrationDeadline: raw.registrationDeadline ?? null,
    bannerUrl: typeof raw.bannerUrl === 'string' ? raw.bannerUrl : undefined,
    accessCodeHash: typeof raw.accessCodeHash === 'string' ? raw.accessCodeHash : null,
    passwordHash: typeof raw.passwordHash === 'string' ? raw.passwordHash : null,
    contestProblems,
    scoring,
    rules: typeof raw.rules === 'string' ? raw.rules : undefined,
  }
}

/** Every contest, regardless of lifecycle/visibility. Admins only — the
 *  rules reject this query for anyone else. */
export async function fetchContests(): Promise<Contest[]> {
  const snapshot = await getDocs(
    query(collection(db, 'contests'), orderBy('startAt', 'asc')),
  )
  return snapshot.docs.map((doc) => mapContest(doc.id, doc.data()))
}

/**
 * Public contest list: published + public only. The two equality filters
 * match the Firestore rule, so the query is permitted for signed-out
 * visitors; drafts and private contests never appear. Sorted client-side
 * by start time (no composite index needed).
 */
export async function fetchPublicContests(): Promise<Contest[]> {
  const snapshot = await getDocs(
    query(
      collection(db, 'contests'),
      where('lifecycle', '==', 'published'),
      where('visibility', '==', 'public'),
    ),
  )
  const contests = snapshot.docs.map((doc) => mapContest(doc.id, doc.data()))
  contests.sort((a, b) => (a.startAt?.toMillis() ?? 0) - (b.startAt?.toMillis() ?? 0))
  return contests
}

/** Single contest by document id. Returns null when missing or unreadable
 *  (e.g. a participant opening a draft, or a visitor opening a private
 *  contest — the rule denies the read). */
export async function fetchContestById(id: string): Promise<Contest | null> {
  const snapshot = await getDoc(doc(db, 'contests', id))
  if (!snapshot.exists()) return null
  return mapContest(snapshot.id, snapshot.data())
}

/** Registered participants of one contest, oldest join first. */
export async function fetchContestParticipants(
  contestId: string,
): Promise<ContestParticipant[]> {
  const snapshot = await getDocs(
    query(collection(db, 'contestParticipants'), where('contestId', '==', contestId)),
  )
  const list = snapshot.docs.map(
    (doc) => ({ id: doc.id, ...doc.data() }) as ContestParticipant,
  )
  list.sort((a, b) => (a.joinedAt?.toMillis() ?? 0) - (b.joinedAt?.toMillis() ?? 0))
  return list
}

/** Every contest one user has joined (for the profile's contest
 *  history). Newest join first. */
export async function fetchUserContestParticipations(
  userId: string,
): Promise<ContestParticipant[]> {
  const snapshot = await getDocs(
    query(collection(db, 'contestParticipants'), where('userId', '==', userId)),
  )
  const list = snapshot.docs.map(
    (doc) => ({ id: doc.id, ...doc.data() }) as ContestParticipant,
  )
  list.sort((a, b) => (b.joinedAt?.toMillis() ?? 0) - (a.joinedAt?.toMillis() ?? 0))
  return list
}

/** Map a raw contestStandings document, tolerating a missing or partial
 *  rows array (e.g. a standings doc written before per-problem cells
 *  existed). Returns null when the document does not exist. */
export function mapContestStandings(
  contestId: string,
  raw: DocumentData,
): ContestStandings {
  const rows: StandingRow[] = Array.isArray(raw.rows)
    ? raw.rows.map((row: DocumentData) => ({
        userId: String(row.userId ?? ''),
        displayName: String(row.displayName ?? ''),
        solvedCount: typeof row.solvedCount === 'number' ? row.solvedCount : 0,
        penaltyMinutes: typeof row.penaltyMinutes === 'number' ? row.penaltyMinutes : 0,
        points: typeof row.points === 'number' ? row.points : 0,
        lastAcceptedAt:
          typeof row.lastAcceptedAt === 'number' ? row.lastAcceptedAt : null,
        problems:
          row.problems && typeof row.problems === 'object' ? row.problems : {},
      }))
    : []
  return {
    contestId,
    scoringType: raw.scoringType === 'points' ? 'points' : 'icpc',
    updatedAtMs: typeof raw.updatedAtMs === 'number' ? raw.updatedAtMs : 0,
    rows,
  }
}

/** Server-computed standings for one contest. Null until the judge
 *  function has written the document (after the first judged contest
 *  submission) — callers show an all-zero table from the participant
 *  list until then. */
export async function fetchContestStandings(
  contestId: string,
): Promise<ContestStandings | null> {
  const snapshot = await getDoc(doc(db, 'contestStandings', contestId))
  if (!snapshot.exists()) return null
  return mapContestStandings(snapshot.id, snapshot.data())
}

/** Live subscription to the server-computed standings. The judge
 *  function rewrites the document after every judged contest
 *  submission, so subscribers see the leaderboard move without
 *  reloading. */
export function subscribeContestStandings(
  contestId: string,
  onData: (standings: ContestStandings | null) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'contestStandings', contestId),
    (snapshot) => {
      onData(
        snapshot.exists()
          ? mapContestStandings(snapshot.id, snapshot.data())
          : null,
      )
    },
    (error) => {
      if (onError) onError(error as Error)
    },
  )
}

/**
 * Live participant counts for a list of contests, counted from actual
 * contestParticipants registrations — never from a stored counter. (The
 * old seeded `participantCount` field on contest documents was fabricated
 * demo data: Weekly #11 showed 132 while it had zero registrations. That
 * field is no longer read anywhere.)
 *
 * One server-side count query per contest (single-field filter, no
 * composite index). Never throws: a contest whose count cannot be read
 * (e.g. a signed-out visitor before the Prompt 4.1 rules publish, which
 * opens reads of public-contest registrations) is simply omitted, and the
 * UI hides its count instead of showing a wrong number.
 */
export async function fetchContestParticipantCounts(
  contestIds: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  await Promise.all(
    contestIds.map(async (contestId) => {
      try {
        const snapshot = await getCountFromServer(
          query(
            collection(db, 'contestParticipants'),
            where('contestId', '==', contestId),
          ),
        )
        counts.set(contestId, snapshot.data().count)
      } catch {
        // Omit — the card hides the count rather than showing a guess.
      }
    }),
  )
  return counts
}

/**
 * Submissions belonging to a contest: problem in the contest's problem
 * list AND created inside [startAt, endAt]. The `in` filter is chunked
 * (max 10 values per query) and the time window is applied client-side,
 * so no composite index is needed. Admins can read every submission;
 * participants can only read their own, so this throws permission-denied
 * for a participant when the contest has other participants' submissions
 * — callers must handle that (see ContestDetailPage).
 */
export async function fetchContestSubmissions(contest: Contest): Promise<Submission[]> {
  const problemIds = contest.contestProblems.map((p) => p.problemId)
  if (problemIds.length === 0) return []
  const results: Submission[] = []
  for (let i = 0; i < problemIds.length; i += 10) {
    const chunk = problemIds.slice(i, i + 10)
    const snapshot = await getDocs(
      query(collection(db, 'submissions'), where('problemId', 'in', chunk)),
    )
    snapshot.docs.forEach((doc) => results.push({ id: doc.id, ...doc.data() } as Submission))
  }
  const start = contest.startAt?.toMillis() ?? 0
  const end = contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY
  return results
    .filter((submission) => {
      const created = submission.createdAt?.toMillis() ?? 0
      return created >= start && created <= end
    })
    .sort((a, b) => (a.createdAt?.toMillis() ?? 0) - (b.createdAt?.toMillis() ?? 0))
}

export async function fetchUserSubmissions(userId: string, max = 10): Promise<Submission[]> {
  // No orderBy here on purpose: where(userId) + orderBy(createdAt) needs a
  // composite index, and a missing index made the whole dashboard fail.
  // Fetch the user's submissions (single-field filter needs no index) and
  // sort newest-first client-side, matching the note at the top of this file.
  const snapshot = await getDocs(
    query(collection(db, 'submissions'), where('userId', '==', userId)),
  )
  const all = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Submission)
  all.sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0))
  return all.slice(0, max)
}

/** Participant dashboard stats, derived from the user's own submissions. */
export async function fetchUserStats(userId: string): Promise<{
  totalSubmissions: number
  problemsSolved: number
  acceptanceRate: number
}> {
  const snapshot = await getDocs(
    query(collection(db, 'submissions'), where('userId', '==', userId)),
  )
  const submissions = snapshot.docs.map((doc) => doc.data() as Submission)
  const accepted = submissions.filter((s) => s.status === 'accepted')
  const solvedIds = new Set(accepted.map((s) => s.problemId))
  return {
    totalSubmissions: submissions.length,
    problemsSolved: solvedIds.size,
    acceptanceRate:
      submissions.length === 0
        ? 0
        : Math.round((accepted.length / submissions.length) * 100),
  }
}

export async function fetchRecentSubmissions(max = 8): Promise<Submission[]> {
  const snapshot = await getDocs(
    query(collection(db, 'submissions'), orderBy('createdAt', 'desc'), limit(max)),
  )
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Submission)
}
