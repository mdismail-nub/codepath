import { auth } from './firebase'
import type { SubmissionStatus } from './types'

/** Human-readable label for every submission verdict. */
export const SUBMISSION_STATUS_LABEL: Record<SubmissionStatus, string> = {
  pending: 'Pending',
  judging: 'Judging',
  accepted: 'Accepted',
  'wrong-answer': 'Wrong Answer',
  'time-limit-exceeded': 'Time Limit Exceeded',
  'memory-limit-exceeded': 'Memory Limit Exceeded',
  'compilation-error': 'Compilation Error',
  'runtime-error': 'Runtime Error',
  'internal-error': 'Internal Error',
}

/** Tailwind text colour per verdict (used by dashboard/profile/history). */
export const SUBMISSION_STATUS_CLASS: Record<SubmissionStatus, string> = {
  pending: 'text-amber-700 dark:text-amber-300',
  judging: 'text-amber-700 dark:text-amber-300',
  accepted: 'text-emerald-700 dark:text-emerald-300',
  'wrong-answer': 'text-red-700 dark:text-red-300',
  'time-limit-exceeded': 'text-red-700 dark:text-red-300',
  'memory-limit-exceeded': 'text-red-700 dark:text-red-300',
  'compilation-error': 'text-red-700 dark:text-red-300',
  'runtime-error': 'text-red-700 dark:text-red-300',
  'internal-error': 'text-red-700 dark:text-red-300',
}

export interface RunCaseResult {
  index: number
  passed: boolean
  verdict: SubmissionStatus
  stdout: string
  stderr: string
  compileOutput: string
  timeMs: number | null
  memoryKb: number | null
}

export interface RunResponse {
  mode: 'run'
  verdict: SubmissionStatus
  timeMs: number | null
  memoryKb: number | null
  passedCases: number
  totalCases: number
  cases: RunCaseResult[]
}

export interface SubmitCaseResult {
  index: number
  passed: boolean
  verdict: SubmissionStatus
  timeMs: number | null
  memoryKb: number | null
}

export interface SubmitResponse {
  mode: 'submit'
  submissionId: string
  verdict: SubmissionStatus
  timeMs: number | null
  memoryKb: number | null
  passedCases: number
  totalCases: number
  score: number
  compileOutput: string
  stderr: string
  cases: SubmitCaseResult[]
}

export interface JudgeRequest {
  problemId: string
  languageKey: string
  source: string
  mode: 'run' | 'submit'
  submissionId?: string
  /** Contest the submission belongs to, when submitted from the contest
   *  workspace. The judge function validates it (contest exists, problem
   *  is in it, caller is registered, contest is running) and recomputes
   *  that contest's standings after judging. */
  contestId?: string
}

export class JudgeError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * Calls the serverless judge (POST /api/judge/run). The caller is
 * authenticated with their Firebase ID token; hidden test cases are never
 * sent to or returned from this endpoint — the function fetches them
 * server-side with its own service credentials.
 */
export async function callJudge(request: JudgeRequest): Promise<RunResponse | SubmitResponse> {
  const user = auth?.currentUser ?? null
  if (!user) throw new JudgeError(401, 'You must be signed in to run or submit code.')
  const idToken = await user.getIdToken()
  const response = await fetch('/api/judge/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...request, idToken }),
  })
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok) {
    throw new JudgeError(
      response.status,
      typeof data.error === 'string' ? data.error : `Judge request failed (${response.status}).`,
    )
  }
  return data as unknown as RunResponse | SubmitResponse
}
