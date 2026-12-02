import type { Timestamp } from 'firebase/firestore'

export type Role = 'participant' | 'admin'

export type Difficulty = 'Easy' | 'Medium' | 'Hard'

export type ContestStatus = 'upcoming' | 'running' | 'ended'

/** Scoring mode for a contest. 'icpc' ranks by solved count then
 *  penalty; 'points' ranks by total points then earliest last solve.
 *  Configurable per contest so new modes can be added without changing
 *  the standings engine (see src/lib/scoring.ts). */
export type ScoringType = 'icpc' | 'points'

export interface ScoringConfig {
  type: ScoringType
  /** Penalty minutes per wrong submission before an Accepted one (ICPC). */
  penaltyPerWrongMinutes: number
  /** When true, compilation errors also add penalty (ICPC default: false). */
  compileErrorCountsAsPenalty: boolean
}

/** One cell of a standings row — a participant's result on one problem. */
export interface StandingProblemCell {
  letter: string
  status: 'solved' | 'attempted' | 'unattempted'
  /** Judged non-Accepted submissions before the first Accepted (0 when unattempted). */
  attempts: number
  /** Penalty-counted wrong submissions before the first Accepted. */
  wrongBeforeAc: number
  /** Minutes from the contest start to the first Accepted; null when unsolved. */
  acMinutes: number | null
}

/** One row of a contest standings table. */
export interface StandingRow {
  userId: string
  displayName: string
  solvedCount: number
  /** ICPC total penalty in minutes (0 in points mode). */
  penaltyMinutes: number
  /** Sum of contest points for each distinct solved problem. */
  points: number
  /** Epoch ms of the last counted Accepted submission (the latest of the
   *  earliest Accepted per solved problem). Null when nothing is solved. */
  lastAcceptedAt: number | null
  /** Keyed by problem id. */
  problems: Record<string, StandingProblemCell>
}

/**
 * Server-computed standings for one contest, stored at
 * `contestStandings/{contestId}`.
 *
 * Why a document, not a client-side computation: participants cannot
 * read each other's submissions (the rules deny it — submission code
 * would leak), so the full leaderboard cannot be computed in the
 * browser. The judge function recomputes this document after every
 * judged contest submission (it runs with the service user), and every
 * client subscribes to it live. Only admins may write it.
 */
export interface ContestStandings {
  contestId: string
  scoringType: ScoringType
  /** Epoch ms of the last recompute. */
  updatedAtMs: number
  rows: StandingRow[]
}

/** Admin-controlled lifecycle of a contest. A missing value on old
 *  documents means 'published' (see getLifecycle in src/lib/contests.ts). */
export type ContestLifecycle = 'draft' | 'published' | 'cancelled'

export type ContestVisibility = 'public' | 'private'

/** One problem inside a contest, with contest-specific settings. */
export interface ContestProblemEntry {
  problemId: string
  /** Auto-assigned letter (A, B, C, …) from the entry's order. */
  letter: string
  /** Points awarded for an Accepted submission in this contest. */
  points: number
  /** Zero-based position in the contest problem list. */
  order: number
  /** Optional unlock time (Asia/Dhaka) — the problem is locked before this. */
  availableAt: Timestamp | null
}

/**
 * Submission verdicts. The judge function (api/judge/run.ts) writes these;
 * 'accepted' is the value dashboard stats and solved status check for.
 */
export type SubmissionStatus =
  | 'pending'
  | 'judging'
  | 'accepted'
  | 'wrong-answer'
  | 'time-limit-exceeded'
  | 'memory-limit-exceeded'
  | 'compilation-error'
  | 'runtime-error'
  | 'internal-error'

export interface UserProfile {
  uid: string
  email: string
  displayName: string
  role: Role
  bio?: string
  createdAt: Timestamp | null
  /** Demo accounts created by the seed script are flagged so the UI can label them. */
  isDemo?: boolean
}

export interface SampleTestCase {
  input: string
  output: string
  /** Optional human-readable explanation shown to participants. */
  explanation?: string
}

export interface HiddenTestCase {
  id: string
  input: string
  output: string
}

export type ProblemStatus = 'draft' | 'published' | 'unpublished'

export interface Problem {
  id: string
  title: string
  slug: string
  /** Short human-readable ID shown in the library, e.g. "CP-1001". Unique. */
  problemCode: string
  difficulty: Difficulty
  tags: string[]
  description: string
  inputFormat: string
  outputFormat: string
  constraints: string
  /** Sample cases are public and live on the problem document. */
  sampleTestCases: SampleTestCase[]
  sampleTestCaseCount: number
  /** Denormalised count of docs in the hiddenTestCases subcollection. */
  hiddenTestCaseCount: number
  timeLimitMs: number
  memoryLimitMb: number
  points: number
  status: ProblemStatus
  acceptanceRate: number
  totalSubmissions: number
  isDemo: boolean
  createdBy: string | null
  createdAt: Timestamp | null
  updatedAt: Timestamp | null
}

export interface Contest {
  id: string
  title: string
  description: string
  /** Stored status (kept for backward compatibility). The UI computes the
   *  live display status from lifecycle + startAt/endAt instead. */
  status: ContestStatus
  startAt: Timestamp | null
  endAt: Timestamp | null
  durationMinutes: number
  /** Legacy flat list of problem ids — kept in sync with contestProblems. */
  problemIds: string[]
  isDemo: boolean
  createdAt: Timestamp | null
  /** 'draft' contests are admin-only; 'published' are visible per
   *  visibility; 'cancelled' contests are admin-only. Missing on old
   *  documents means 'published'. */
  lifecycle: ContestLifecycle
  visibility: ContestVisibility
  /** Last time a participant may join (Asia/Dhaka). Null = no deadline. */
  registrationDeadline: Timestamp | null
  /** Optional banner image URL (external link only — no Storage upload). */
  bannerUrl?: string
  /** SHA-256 hash of the optional private-contest access code. The
   *  plaintext code is never stored. Null when no code is set. */
  accessCodeHash?: string | null
  /** SHA-256 hash of the optional contest password. Never stored plaintext. */
  passwordHash?: string | null
  /** Problems with contest-specific letter/points/order/availability. */
  contestProblems: ContestProblemEntry[]
  /** Scoring configuration (Prompt 5). Absent on old documents → ICPC
   *  with 20 penalty minutes per wrong submission (see scoringConfigFor). */
  scoring?: ScoringConfig
  /** Contest rules shown to participants on the overview page. Empty or
   *  absent → the standard rules text is shown instead. */
  rules?: string
}

export interface Submission {
  id: string
  userId: string
  problemId: string
  problemTitle: string
  problemCode?: string
  language: string
  /** Stable language key, e.g. 'cpp17' — see src/lib/languages.ts. */
  languageKey?: string
  code: string
  status: SubmissionStatus
  /** Human-readable verdict shown in the UI. */
  verdict: string
  /** Max wall/CPU time across judged cases, milliseconds (judge-written). */
  timeMs?: number | null
  /** Max memory across judged cases, kilobytes (judge-written). */
  memoryKb?: number | null
  /** Cases passed / total cases (judge-written, submit mode only). */
  passedCases?: number | null
  totalCases?: number | null
  /** Points earned: problem points when Accepted, else 0 (judge-written). */
  score?: number | null
  /** Judge-side error message, e.g. when the judge service failed. */
  error?: string | null
  /** Contest this submission was made in, when submitted from the
   *  contest workspace (Prompt 5). Absent for plain problem-page
   *  submissions — those still count toward a contest's standings when
   *  they fall inside its window (the Prompt 4 behaviour). */
  contestId?: string | null
  createdAt: Timestamp | null
}

export interface ContestParticipant {
  id: string
  contestId: string
  userId: string
  displayName: string
  /** Legacy documents written before Prompt 4.1 stored the email here.
   *  New joins do NOT store it (emails stay in users/{uid}, so
   *  registration lists can be readable for public contests without
   *  exposing emails). Admin exports/search resolve it from the profile. */
  email?: string
  joinedAt: Timestamp | null
}

/** One row of a contest leaderboard. */
export interface LeaderboardRow {
  userId: string
  displayName: string
  /** Sum of contest points for each distinct solved problem. */
  points: number
  solvedCount: number
  /** Epoch ms of the last counted Accepted submission (the latest of the
   *  earliest Accepted per solved problem). Tie-break: earlier wins.
   *  Null when the participant has solved nothing. */
  lastAcceptedAt: number | null
}
