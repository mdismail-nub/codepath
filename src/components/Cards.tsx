import { Link } from 'react-router-dom'
import { computeDisplayStatus, getLifecycle } from '../lib/contests'
import { formatDhaka } from '../lib/time'
import type { Contest, Problem } from '../lib/types'
import { Badge, DemoBadge } from './Badge'

const difficultyTone = {
  Easy: 'green',
  Medium: 'amber',
  Hard: 'red',
} as const

export function ProblemCard({ problem }: { problem: Problem }) {
  return (
    <Link
      to={`/problems/${problem.id}`}
      className="group block rounded-xl border border-zinc-200 bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:border-zinc-300 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-semibold text-zinc-900 group-hover:underline dark:text-white">
          {problem.title}
        </h3>
        <Badge tone={difficultyTone[problem.difficulty]}>{problem.difficulty}</Badge>
      </div>
      <p className="mt-1 font-mono text-xs text-zinc-400 dark:text-zinc-500">
        {problem.problemCode} · {problem.points} points
      </p>
      <p className="mt-2 line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400">
        {problem.description}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {problem.tags.slice(0, 3).map((tag) => (
          <span
            key={tag}
            className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
          >
            {tag}
          </span>
        ))}
        {problem.isDemo && <DemoBadge />}
      </div>
      <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500">
        {problem.acceptanceRate}% acceptance · {problem.totalSubmissions} submissions
      </p>
    </Link>
  )
}

const statusTone = {
  upcoming: 'blue',
  running: 'green',
  ended: 'zinc',
} as const

export function formatDate(timestamp: { toDate: () => Date } | null): string {
  if (!timestamp) return 'Date to be announced'
  return timestamp.toDate().toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Contest times are shown in Asia/Dhaka, computed live from the contest
 *  lifecycle and times (not the stored status, which goes stale).
 *
 *  The participant count is a live count of actual registrations, passed
 *  in by the caller (see fetchContestParticipantCounts) — it is never
 *  read from a stored field on the contest document. When the count is
 *  not available (null/undefined), the card shows no count at all rather
 *  than a fabricated number. */
export function ContestCard({
  contest,
  participantCount = null,
}: {
  contest: Contest
  participantCount?: number | null
}) {
  const displayStatus = computeDisplayStatus(contest)
  const lifecycle = getLifecycle(contest)
  return (
    <Link
      to={`/contests/${contest.id}`}
      className="group block rounded-xl border border-zinc-200 bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:border-zinc-300 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-semibold text-zinc-900 group-hover:underline dark:text-white">
          {contest.title}
        </h3>
        <span className="flex shrink-0 gap-1.5">
          <Badge tone={statusTone[displayStatus]}>
            {displayStatus === 'running'
              ? 'Live now'
              : displayStatus === 'upcoming'
                ? 'Upcoming'
                : 'Ended'}
          </Badge>
          {contest.visibility === 'private' && <Badge tone="blue">Private</Badge>}
        </span>
      </div>
      <p className="mt-2 line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400">
        {contest.description}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-500 dark:text-zinc-400">
        <span>{formatDhaka(contest.startAt)}</span>
        <span>{contest.durationMinutes} min</span>
        {typeof participantCount === 'number' && (
          <span>
            {participantCount} participant{participantCount === 1 ? '' : 's'}
          </span>
        )}
      </div>
      {contest.isDemo && (
        <div className="mt-3">
          <DemoBadge />
        </div>
      )}
      {lifecycle === 'cancelled' && (
        <div className="mt-3">
          <Badge tone="red">Cancelled</Badge>
        </div>
      )}
    </Link>
  )
}
