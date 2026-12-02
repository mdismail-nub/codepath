import { Link } from 'react-router-dom'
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

export function ContestCard({ contest }: { contest: Contest }) {
  return (
    <Link
      to={`/contests/${contest.id}`}
      className="group block rounded-xl border border-zinc-200 bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:border-zinc-300 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-semibold text-zinc-900 group-hover:underline dark:text-white">
          {contest.title}
        </h3>
        <Badge tone={statusTone[contest.status]}>
          {contest.status === 'running'
            ? 'Live now'
            : contest.status === 'upcoming'
              ? 'Upcoming'
              : 'Ended'}
        </Badge>
      </div>
      <p className="mt-2 line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400">
        {contest.description}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-500 dark:text-zinc-400">
        <span>{formatDate(contest.startAt)}</span>
        <span>{contest.durationMinutes} min</span>
        <span>{contest.participantCount} participants</span>
      </div>
      {contest.isDemo && (
        <div className="mt-3">
          <DemoBadge />
        </div>
      )}
    </Link>
  )
}
