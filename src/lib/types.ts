import type { Timestamp } from 'firebase/firestore'

export type Role = 'participant' | 'admin'

export type Difficulty = 'Easy' | 'Medium' | 'Hard'

export type ContestStatus = 'upcoming' | 'running' | 'ended'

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
  status: ContestStatus
  startAt: Timestamp | null
  endAt: Timestamp | null
  durationMinutes: number
  participantCount: number
  problemIds: string[]
  isDemo: boolean
  createdAt: Timestamp | null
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
  createdAt: Timestamp | null
}

export interface ContestParticipant {
  id: string
  contestId: string
  userId: string
  displayName: string
  joinedAt: Timestamp | null
}
