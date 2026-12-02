import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
  type DocumentData,
} from 'firebase/firestore'
import { db } from './firebase'
import type { Contest, HiddenTestCase, Problem, Submission } from './types'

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

export async function fetchContests(): Promise<Contest[]> {
  const snapshot = await getDocs(
    query(collection(db, 'contests'), orderBy('startAt', 'asc')),
  )
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as Contest)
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
