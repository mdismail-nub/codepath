import type { Timestamp } from 'firebase/firestore'

export type Role = 'participant' | 'admin'

export type Difficulty = 'Easy' | 'Medium' | 'Hard'

export type ContestStatus = 'upcoming' | 'running' | 'ended'

export type SubmissionStatus = 'pending' | 'accepted' | 'wrong-answer' | 'runtime-error'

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
  language: string
  code: string
  status: SubmissionStatus
  /** Human-readable verdict shown while judging is not yet implemented. */
  verdict: string
  createdAt: Timestamp | null
}

export interface ContestParticipant {
  id: string
  contestId: string
  userId: string
  displayName: string
  joinedAt: Timestamp | null
}
