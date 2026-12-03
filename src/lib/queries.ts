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
import { letterForIndex } from './contests'
import { db, handleFirestoreError, OperationType } from './firebase'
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
 */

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
  try {
    const snapshot = await getCountFromServer(collection(db, collectionName))
    return snapshot.data().count
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, collectionName)
  }
}

export async function countPublishedProblems(): Promise<number> {
  try {
    const snapshot = await getCountFromServer(
      query(collection(db, 'problems'), where('status', '==', 'published')),
    )
    return snapshot.data().count
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'problems')
  }
}

export async function countPublicContests(): Promise<number> {
  try {
    const snapshot = await getCountFromServer(
      query(
        collection(db, 'contests'),
        where('lifecycle', '==', 'published'),
        where('visibility', '==', 'public'),
      ),
    )
    return snapshot.data().count
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'contests')
  }
}

export async function fetchProblems(): Promise<Problem[]> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'problems'), where('status', '==', 'published')),
    )
    return snapshot.docs.map((d) => mapProblem(d.id, d.data())).sort(byNewest)
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'problems')
  }
}

export async function fetchAllProblems(): Promise<Problem[]> {
  try {
    const snapshot = await getDocs(collection(db, 'problems'))
    return snapshot.docs.map((d) => mapProblem(d.id, d.data())).sort(byNewest)
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'problems')
  }
}

export async function fetchProblemById(id: string): Promise<Problem | null> {
  const path = `problems/${id}`
  try {
    const snapshot = await getDoc(doc(db, 'problems', id))
    if (!snapshot.exists()) return null
    return mapProblem(snapshot.id, snapshot.data())
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path)
  }
}

export async function fetchHiddenTestCases(problemId: string): Promise<HiddenTestCase[]> {
  const path = `problems/${problemId}/hiddenTestCases`
  try {
    const snapshot = await getDocs(collection(db, 'problems', problemId, 'hiddenTestCases'))
    return snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<HiddenTestCase, 'id'>) }))
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path)
  }
}

export async function fetchUserProblemProgress(userId: string): Promise<{
  solved: Set<string>
  attempted: Set<string>
}> {
  try {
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
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'submissions')
  }
}

export async function fetchUserProblemSubmissions(
  userId: string,
  problemId: string,
): Promise<Submission[]> {
  try {
    const snapshot = await getDocs(
      query(
        collection(db, 'submissions'),
        where('userId', '==', userId),
        where('problemId', '==', problemId),
      ),
    )
    return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as Submission)
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'submissions')
  }
}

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
    requiresAccessCode:
      raw.requiresAccessCode === true ||
      (typeof raw.accessCodeHash === 'string' && raw.accessCodeHash.length > 0),
    requiresPassword:
      raw.requiresPassword === true ||
      (typeof raw.passwordHash === 'string' && raw.passwordHash.length > 0),
    contestProblems,
    scoring,
    rules: typeof raw.rules === 'string' ? raw.rules : undefined,
  }
}

export async function fetchContests(): Promise<Contest[]> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'contests'), orderBy('startAt', 'asc')),
    )
    return snapshot.docs.map((d) => mapContest(d.id, d.data()))
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'contests')
  }
}

export async function fetchPublicContests(): Promise<Contest[]> {
  try {
    const snapshot = await getDocs(
      query(
        collection(db, 'contests'),
        where('lifecycle', '==', 'published'),
        where('visibility', '==', 'public'),
      ),
    )
    const contests = snapshot.docs.map((d) => mapContest(d.id, d.data()))
    contests.sort((a, b) => (a.startAt?.toMillis() ?? 0) - (b.startAt?.toMillis() ?? 0))
    return contests
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'contests')
  }
}

export async function fetchContestById(id: string): Promise<Contest | null> {
  const path = `contests/${id}`
  try {
    const snapshot = await getDoc(doc(db, 'contests', id))
    if (!snapshot.exists()) return null
    return mapContest(snapshot.id, snapshot.data())
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path)
  }
}

export async function fetchContestParticipationDoc(
  contestId: string,
  userId: string,
): Promise<ContestParticipant | null> {
  const docId = `${contestId}_${userId}`
  const path = `contestParticipants/${docId}`
  try {
    const snapshot = await getDoc(doc(db, 'contestParticipants', docId))
    if (!snapshot.exists()) return null
    return { id: snapshot.id, ...snapshot.data() } as ContestParticipant
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path)
  }
}

export async function fetchContestParticipants(
  contestId: string,
): Promise<ContestParticipant[]> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'contestParticipants'), where('contestId', '==', contestId)),
    )
    const list = snapshot.docs.map(
      (d) => ({ id: d.id, ...d.data() }) as ContestParticipant,
    )
    list.sort((a, b) => (a.joinedAt?.toMillis() ?? 0) - (b.joinedAt?.toMillis() ?? 0))
    return list
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'contestParticipants')
  }
}

export async function fetchUserContestParticipations(
  userId: string,
): Promise<ContestParticipant[]> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'contestParticipants'), where('userId', '==', userId)),
    )
    const list = snapshot.docs.map(
      (d) => ({ id: d.id, ...d.data() }) as ContestParticipant,
    )
    list.sort((a, b) => (b.joinedAt?.toMillis() ?? 0) - (a.joinedAt?.toMillis() ?? 0))
    return list
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'contestParticipants')
  }
}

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

export async function fetchContestStandings(
  contestId: string,
): Promise<ContestStandings | null> {
  const path = `contestStandings/${contestId}`
  try {
    const snapshot = await getDoc(doc(db, 'contestStandings', contestId))
    if (!snapshot.exists()) return null
    return mapContestStandings(snapshot.id, snapshot.data())
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path)
  }
}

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

export async function fetchContestSubmissions(contest: Contest): Promise<Submission[]> {
  const problemIds = contest.contestProblems.map((p) => p.problemId)
  if (problemIds.length === 0) return []
  const results: Submission[] = []
  try {
    for (let i = 0; i < problemIds.length; i += 10) {
      const chunk = problemIds.slice(i, i + 10)
      const snapshot = await getDocs(
        query(collection(db, 'submissions'), where('problemId', 'in', chunk)),
      )
      snapshot.docs.forEach((d) => results.push({ id: d.id, ...d.data() } as Submission))
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'submissions')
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
  try {
    const snapshot = await getDocs(
      query(collection(db, 'submissions'), where('userId', '==', userId)),
    )
    const all = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as Submission)
    all.sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0))
    return all.slice(0, max)
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'submissions')
  }
}

export async function fetchUserStats(userId: string): Promise<{
  totalSubmissions: number
  problemsSolved: number
  acceptanceRate: number
}> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'submissions'), where('userId', '==', userId)),
    )
    const submissions = snapshot.docs.map((d) => d.data() as Submission)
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
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'submissions')
  }
}

export async function fetchRecentSubmissions(max = 8): Promise<Submission[]> {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'submissions'), orderBy('createdAt', 'desc'), limit(max)),
    )
    return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as Submission)
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'submissions')
  }
}
