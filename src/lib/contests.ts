/**
 * Pure contest logic — no Firebase, no DOM (except the clipboard helper at
 * the bottom). Everything here is unit-tested offline by
 * scripts/verify-contests-local.ts.
 */
import { formatDhaka } from './time'
import type {
  Contest,
  ContestLifecycle,
  ContestProblemEntry,
  ContestStatus,
  LeaderboardRow,
  Problem,
} from './types'

// --- Lifecycle / display status -------------------------------------------

/** Old contest documents have no lifecycle field — they are published. */
export function getLifecycle(contest: Pick<Contest, 'lifecycle'>): ContestLifecycle {
  return contest.lifecycle ?? 'published'
}

/**
 * Live display status, computed from lifecycle + times instead of trusting
 * the stored `status` field (which goes stale). Cancelled contests read as
 * ended; drafts keep their time-based status for admin sorting but are
 * never shown publicly.
 */
export function computeDisplayStatus(
  contest: Pick<Contest, 'lifecycle' | 'status' | 'startAt' | 'endAt'>,
  nowMs: number = Date.now(),
): ContestStatus {
  if (getLifecycle(contest) === 'cancelled') return 'ended'
  const start = contest.startAt?.toMillis() ?? null
  const end = contest.endAt?.toMillis() ?? null
  if (start !== null && nowMs < start) return 'upcoming'
  if (end !== null && nowMs >= end) return 'ended'
  if (start !== null && end !== null && nowMs >= start && nowMs < end) return 'running'
  return contest.status ?? 'upcoming'
}

/** True when the contest may appear in the public list. */
export function isPubliclyVisible(
  contest: Pick<Contest, 'lifecycle' | 'visibility'>,
): boolean {
  return getLifecycle(contest) === 'published' && (contest.visibility ?? 'public') === 'public'
}

export function isContestRunning(
  contest: Pick<Contest, 'lifecycle' | 'status' | 'startAt' | 'endAt'>,
  nowMs: number = Date.now(),
): boolean {
  return computeDisplayStatus(contest, nowMs) === 'running'
}

// --- Problem letters / ordering -------------------------------------------

/** 0 → A, 25 → Z, 26 → AA, 27 → AB, … */
export function letterForIndex(index: number): string {
  let n = index
  let letter = ''
  do {
    letter = String.fromCharCode(65 + (n % 26)) + letter
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return letter
}

export type ContestProblemDraft = Omit<ContestProblemEntry, 'letter' | 'order'> & {
  letter?: string
  order?: number
}

/**
 * Sort entries by order, reassign letters (A, B, C, …) and orders (0, 1,
 * 2, …), and fill missing points from the problem's own points. Explicit
 * points are kept as-is.
 */
export function normalizeContestProblems(
  entries: ContestProblemDraft[],
  problemsById: Map<string, Problem>,
): ContestProblemEntry[] {
  const sorted = [...entries].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return sorted.map((entry, index) => ({
    problemId: entry.problemId,
    letter: letterForIndex(index),
    points:
      typeof entry.points === 'number' && Number.isFinite(entry.points)
        ? entry.points
        : (problemsById.get(entry.problemId)?.points ?? 0),
    order: index,
    availableAt: entry.availableAt ?? null,
  }))
}

// --- Problem chunking (Firestore `in` queries) ---------------------------

/** Split problem ids into chunks of at most 10 for Firestore `in`
 *  queries (the `in` operator accepts at most 10 values). Pure, so the
 *  admin dashboard can track first-snapshot readiness per chunk. */
export function chunkProblemIds(problemIds: string[]): string[][] {
  const chunks: string[][] = []
  for (let i = 0; i < problemIds.length; i += 10) {
    chunks.push(problemIds.slice(i, i + 10))
  }
  return chunks
}

// --- Participant counts ---------------------------------------------------

/**
 * Distinct registered participants. Registrations use the deterministic
 * document id `{contestId}_{userId}`, so a second join overwrites the
 * same document instead of creating a second registration — but count
 * distinct userIds anyway, so a duplicate row (e.g. written by an older
 * client) can never inflate a displayed count.
 */
export function countUniqueParticipants(
  registrations: Array<{ userId: string }>,
): number {
  return new Set(registrations.map((r) => r.userId)).size
}

// --- Leaderboard ----------------------------------------------------------

/**
 * Leaderboard rule (shown in the UI wherever standings appear):
 * points = sum of the contest points for each distinct problem the
 * participant has Accepted (only the first Accepted per problem counts,
 * and only submissions inside the contest window count). Ties break by
 * the earliest time of the last counted Accepted submission — whoever
 * finished their last solved problem first ranks higher.
 */
export interface LeaderboardSubmission {
  userId: string
  problemId: string
  status: string
  /** Epoch ms of the submission. */
  createdAtMs: number
}

export function computeLeaderboard(
  contestProblems: ContestProblemEntry[],
  submissions: LeaderboardSubmission[],
  participants: Array<{ userId: string; displayName: string }>,
  windowStartMs: number,
  windowEndMs: number,
): LeaderboardRow[] {
  const pointsByProblem = new Map(contestProblems.map((p) => [p.problemId, p.points]))
  // Earliest Accepted per (user, problem) inside the window.
  const firstAccepted = new Map<string, number>()
  for (const submission of submissions) {
    if (submission.status !== 'accepted') continue
    if (!pointsByProblem.has(submission.problemId)) continue
    if (submission.createdAtMs < windowStartMs || submission.createdAtMs > windowEndMs) continue
    const key = `${submission.userId}::${submission.problemId}`
    const previous = firstAccepted.get(key)
    if (previous === undefined || submission.createdAtMs < previous) {
      firstAccepted.set(key, submission.createdAtMs)
    }
  }

  const rows: LeaderboardRow[] = participants.map((participant) => {
    let points = 0
    let solvedCount = 0
    let lastAcceptedAt: number | null = null
    for (const [problemId, problemPoints] of pointsByProblem) {
      const acceptedAt = firstAccepted.get(`${participant.userId}::${problemId}`)
      if (acceptedAt === undefined) continue
      points += problemPoints
      solvedCount += 1
      if (lastAcceptedAt === null || acceptedAt > lastAcceptedAt) {
        lastAcceptedAt = acceptedAt
      }
    }
    return { userId: participant.userId, displayName: participant.displayName, points, solvedCount, lastAcceptedAt }
  })

  rows.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points
    if (a.lastAcceptedAt === null && b.lastAcceptedAt === null) return 0
    if (a.lastAcceptedAt === null) return 1
    if (b.lastAcceptedAt === null) return -1
    if (a.lastAcceptedAt !== b.lastAcceptedAt) return a.lastAcceptedAt - b.lastAcceptedAt
    return a.displayName.localeCompare(b.displayName)
  })
  return rows
}

/** Count contest submissions (and accepted ones) inside the time window. */
export function countContestSubmissions(
  submissions: LeaderboardSubmission[],
  problemIds: string[],
  windowStartMs: number,
  windowEndMs: number,
): { total: number; accepted: number } {
  const ids = new Set(problemIds)
  let total = 0
  let accepted = 0
  for (const submission of submissions) {
    if (!ids.has(submission.problemId)) continue
    if (submission.createdAtMs < windowStartMs || submission.createdAtMs > windowEndMs) continue
    total += 1
    if (submission.status === 'accepted') accepted += 1
  }
  return { total, accepted }
}

// --- Participant CSV ------------------------------------------------------

export interface ParticipantCsvRow {
  displayName: string
  email: string
  /** Epoch ms of the join, or null when unknown. */
  joinedAtMs: number | null
}

function csvEscape(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** CSV export for the admin participant list. Times are Asia/Dhaka. */
export function buildParticipantCsv(rows: ParticipantCsvRow[]): string {
  const lines = ['Name,Email,Joined (Asia/Dhaka)']
  for (const row of rows) {
    const joined =
      row.joinedAtMs === null
        ? '—'
        : formatDhaka(new Date(row.joinedAtMs))
    lines.push(
      [csvEscape(row.displayName), csvEscape(row.email), csvEscape(joined)].join(','),
    )
  }
  return lines.join('\n')
}

/** Trigger a client-side download of a CSV file. */
export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

// --- Access codes & passwords (hash-only storage) -------------------------

/**
 * Only the SHA-256 hash of an access code or contest password is ever
 * stored in Firestore. The plaintext is shown to the admin exactly once,
 * at creation/regeneration, and never written anywhere.
 */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // no 0/O/1/I/L

/** Random 8-character access code from an unambiguous alphabet. */
export function generateAccessCode(length = 8): string {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
}

/** Codes are case-insensitive — always hash the uppercased form. */
export async function hashAccessCode(code: string): Promise<string> {
  return sha256Hex(code.trim().toUpperCase())
}

export async function verifyAccessCode(code: string, hash: string): Promise<boolean> {
  if (!hash) return false
  return (await hashAccessCode(code)) === hash
}

/** Passwords are case-sensitive — hashed exactly as typed. */
export async function hashContestPassword(password: string): Promise<string> {
  return sha256Hex(password)
}

export async function verifyContestPassword(
  password: string,
  hash: string,
): Promise<boolean> {
  if (!hash) return false
  return (await hashContestPassword(password)) === hash
}

// --- Invitation links -----------------------------------------------------

export function contestInviteUrl(
  origin: string,
  contestId: string,
  code?: string | null,
): string {
  const url = `${origin}/contests/${contestId}`
  return code ? `${url}?code=${encodeURIComponent(code)}` : url
}

/** Copy text to the clipboard, with a textarea fallback for older browsers. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(textarea)
      return ok
    } catch {
      return false
    }
  }
}
