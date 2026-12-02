/**
 * Contest scoring engine — pure, no Firebase, no DOM. Unit-tested by
 * scripts/verify-contests-local.ts (and mirrored by the judge function's
 * own copy in api/judge/run.ts, which cannot import from src/).
 *
 * Two scoring modes, chosen per contest (Contest.scoring, default ICPC):
 *
 * - ICPC: rank by solved count first, then total penalty. Penalty for a
 *   solved problem is the minutes from the contest start to the first
 *   Accepted submission, plus `penaltyPerWrongMinutes` for every wrong
 *   submission made before that acceptance. Unsolved problems contribute
 *   no penalty.
 * - Points: rank by total points first (the sum of the contest points
 *   for each distinct solved problem), then by the earliest time of the
 *   last counted Accepted submission. This is the scoring the admin
 *   dashboard and participant page used before Prompt 5.
 *
 * Which submissions count as a "wrong attempt" (ICPC penalty):
 * wrong-answer, time-limit-exceeded, memory-limit-exceeded and
 * runtime-error always count. Compilation errors mark the problem as
 * attempted but add NO penalty by default — that is the ACM ICPC
 * convention (a program that never ran is not a failed attempt) — unless
 * the contest sets compileErrorCountsAsPenalty. Judge failures
 * (internal-error) and not-yet-judged submissions (pending/judging)
 * never count as attempts.
 *
 * Scoping (this also fixes the Prompt 4.1 live-check finding that the
 * admin dashboard counted a submission made before the contest was even
 * created): only submissions by REGISTERED participants, for problems in
 * the contest, created inside [startAt, endAt], count. A submission made
 * before the contest existed, or by someone who never joined, is
 * platform activity, not contest activity.
 */
import type {
  ContestProblemEntry,
  ScoringConfig,
  StandingProblemCell,
  StandingRow,
} from './types'

export type { ScoringConfig } from './types'

export const DEFAULT_SCORING: ScoringConfig = {
  type: 'icpc',
  penaltyPerWrongMinutes: 20,
  compileErrorCountsAsPenalty: false,
}

/** The contest's configured scoring, defaulting to ICPC. Old contest
 *  documents have no `scoring` field — they read as ICPC. */
export function scoringConfigFor(contest: {
  scoring?: ScoringConfig | null | undefined
}): ScoringConfig {
  const raw = contest.scoring
  if (!raw) return { ...DEFAULT_SCORING }
  const type = raw.type === 'points' ? 'points' : 'icpc'
  const penaltyPerWrongMinutes =
    typeof raw.penaltyPerWrongMinutes === 'number' &&
    Number.isFinite(raw.penaltyPerWrongMinutes) &&
    raw.penaltyPerWrongMinutes >= 0
      ? raw.penaltyPerWrongMinutes
      : DEFAULT_SCORING.penaltyPerWrongMinutes
  return {
    type,
    penaltyPerWrongMinutes,
    compileErrorCountsAsPenalty: raw.compileErrorCountsAsPenalty === true,
  }
}

/** One submission, reduced to the fields scoring needs. */
export interface ScoringSubmission {
  userId: string
  problemId: string
  status: string
  /** Epoch ms of the submission. */
  createdAtMs: number
}

/** Judged, non-Accepted verdicts that mark a problem as attempted. */
const ATTEMPT_STATUSES = new Set([
  'wrong-answer',
  'time-limit-exceeded',
  'memory-limit-exceeded',
  'runtime-error',
  'compilation-error',
])

/** Attempt verdicts that add penalty minutes (ICPC). Compilation errors
 *  are added only when the contest opts in (see the header note). */
function countsAsPenalty(status: string, config: ScoringConfig): boolean {
  if (status === 'compilation-error') return config.compileErrorCountsAsPenalty
  return (
    status === 'wrong-answer' ||
    status === 'time-limit-exceeded' ||
    status === 'memory-limit-exceeded' ||
    status === 'runtime-error'
  )
}

export type ProblemAttemptStatus = 'not-attempted' | 'attempted' | 'accepted'

/**
 * One participant's status on one problem, from their own submissions
 * inside the contest window. Used by the workspace sidebar (the full
 * standings rows carry the same information for every participant).
 */
export function problemAttemptStatus(
  submissions: ScoringSubmission[],
  problemId: string,
  startMs: number,
  endMs: number,
): ProblemAttemptStatus {
  let attempted = false
  for (const submission of submissions) {
    if (submission.problemId !== problemId) continue
    if (submission.createdAtMs < startMs || submission.createdAtMs > endMs) continue
    if (submission.status === 'accepted') return 'accepted'
    if (ATTEMPT_STATUSES.has(submission.status)) attempted = true
  }
  return attempted ? 'attempted' : 'not-attempted'
}

export interface ComputeStandingsInput {
  problems: ContestProblemEntry[]
  participants: Array<{ userId: string; displayName: string }>
  submissions: ScoringSubmission[]
  startMs: number
  endMs: number
  config: ScoringConfig
}

/** Ranking comparator, shared by the engine and by clients that merge
 *  extra zero-rows into server-computed standings (e.g. a participant
 *  who joined after the last recompute). */
export function compareStandingRows(
  a: StandingRow,
  b: StandingRow,
  config: ScoringConfig,
): number {
  if (config.type === 'icpc') {
    if (b.solvedCount !== a.solvedCount) return b.solvedCount - a.solvedCount
    if (a.penaltyMinutes !== b.penaltyMinutes) return a.penaltyMinutes - b.penaltyMinutes
  } else {
    if (b.points !== a.points) return b.points - a.points
  }
  if (a.lastAcceptedAt === null && b.lastAcceptedAt === null) {
    return a.displayName.localeCompare(b.displayName)
  }
  if (a.lastAcceptedAt === null) return 1
  if (b.lastAcceptedAt === null) return -1
  if (a.lastAcceptedAt !== b.lastAcceptedAt) return a.lastAcceptedAt - b.lastAcceptedAt
  return a.displayName.localeCompare(b.displayName)
}

/**
 * Full standings for a contest, ranked per the configured scoring mode.
 * Every registered participant gets a row (even with zero solves), so
 * the table is complete before the first submission lands.
 */
export function computeStandings(input: ComputeStandingsInput): StandingRow[] {
  const { problems, participants, submissions, startMs, endMs, config } = input
  const participantIds = new Set(participants.map((p) => p.userId))
  const pointsByProblem = new Map(problems.map((p) => [p.problemId, p.points]))
  const letterByProblem = new Map(problems.map((p) => [p.problemId, p.letter]))

  // Per (user, problem): first Accepted time, and the attempts before it.
  interface PerProblem {
    firstAcceptedMs: number | null
    attempts: number
    wrongBeforeAc: number
  }
  const perProblem = new Map<string, PerProblem>()
  const key = (userId: string, problemId: string) => `${userId}::${problemId}`

  // Sort once so "before the first Accepted" is well-defined even when
  // submissions arrive out of order.
  const ordered = [...submissions]
    .filter(
      (s) =>
        participantIds.has(s.userId) &&
        pointsByProblem.has(s.problemId) &&
        s.createdAtMs >= startMs &&
        s.createdAtMs <= endMs,
    )
    .sort((a, b) => a.createdAtMs - b.createdAtMs)

  for (const submission of ordered) {
    const entry = perProblem.get(key(submission.userId, submission.problemId)) ?? {
      firstAcceptedMs: null,
      attempts: 0,
      wrongBeforeAc: 0,
    }
    if (entry.firstAcceptedMs !== null) continue // solved already — later submissions do not count
    if (submission.status === 'accepted') {
      entry.firstAcceptedMs = submission.createdAtMs
    } else if (ATTEMPT_STATUSES.has(submission.status)) {
      entry.attempts += 1
      if (countsAsPenalty(submission.status, config)) entry.wrongBeforeAc += 1
    }
    perProblem.set(key(submission.userId, submission.problemId), entry)
  }

  const rows: StandingRow[] = participants.map((participant) => {
    let solvedCount = 0
    let penaltyMinutes = 0
    let points = 0
    let lastAcceptedAt: number | null = null
    const cells: Record<string, StandingProblemCell> = {}
    for (const problem of problems) {
      const entry = perProblem.get(key(participant.userId, problem.problemId))
      const firstAcceptedMs = entry?.firstAcceptedMs ?? null
      const solved = firstAcceptedMs !== null
      const acMinutes =
        firstAcceptedMs !== null
          ? Math.max(0, Math.floor((firstAcceptedMs - startMs) / 60_000))
          : null
      if (solved && acMinutes !== null) {
        solvedCount += 1
        points += problem.points
        penaltyMinutes += acMinutes + config.penaltyPerWrongMinutes * (entry?.wrongBeforeAc ?? 0)
        if (lastAcceptedAt === null || firstAcceptedMs > lastAcceptedAt) {
          lastAcceptedAt = firstAcceptedMs
        }
      }
      cells[problem.problemId] = {
        letter: letterByProblem.get(problem.problemId) ?? '?',
        status: solved ? 'solved' : entry && entry.attempts > 0 ? 'attempted' : 'unattempted',
        attempts: entry?.attempts ?? 0,
        wrongBeforeAc: entry?.wrongBeforeAc ?? 0,
        acMinutes,
      }
    }
    return {
      userId: participant.userId,
      displayName: participant.displayName,
      solvedCount,
      penaltyMinutes,
      points,
      lastAcceptedAt,
      problems: cells,
    }
  })

  rows.sort((a, b) => compareStandingRows(a, b, config))
  return rows
}

/** One-line scoring explanation, shown wherever standings appear. */
export function describeScoring(config: ScoringConfig): string {
  if (config.type === 'points') {
    return 'Scoring: points for each distinct problem solved (first Accepted counts). Ties break by whoever finished their last solved problem first.'
  }
  const ce = config.compileErrorCountsAsPenalty
    ? ' Compilation errors also add penalty.'
    : ' Compilation errors do not add penalty.'
  return (
    `Scoring: ICPC — rank by problems solved, then total penalty. Penalty for a solved problem is the minutes from the contest start to your first Accepted, plus ${config.penaltyPerWrongMinutes} minutes for each wrong submission before it. Unsolved problems add no penalty.` +
    ce
  )
}
