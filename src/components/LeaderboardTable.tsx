import type { LeaderboardRow } from '../lib/types'

/**
 * Contest standings table, shared by the admin contest dashboard and the
 * participant contest page. Scoring rule (documented for participants):
 * points = sum of the contest points for each distinct problem solved
 * (first Accepted per problem counts); ties break by the earliest time of
 * the last counted Accepted submission.
 */
export function LeaderboardTable({
  rows,
  highlightUserId,
  emptyMessage = 'No participants yet. Standings will appear here once the contest starts and participants submit solutions.',
}: {
  rows: LeaderboardRow[]
  highlightUserId?: string | null
  emptyMessage?: string
}) {
  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">{emptyMessage}</p>
  }
  return (
    <div>
      <ul className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800">
        {rows.map((row, index) => (
          <li
            key={row.userId}
            className={`flex items-center justify-between gap-3 py-2.5 text-sm ${
              highlightUserId && row.userId === highlightUserId
                ? 'rounded-lg bg-emerald-50 px-2 dark:bg-emerald-950'
                : ''
            }`}
          >
            <span className="w-8 shrink-0 text-zinc-500 dark:text-zinc-400">
              #{index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-zinc-900 dark:text-white">
              {row.displayName}
              {highlightUserId && row.userId === highlightUserId && (
                <span className="ml-2 text-xs font-normal text-emerald-700 dark:text-emerald-300">
                  (you)
                </span>
              )}
            </span>
            <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
              {row.solvedCount} solved
            </span>
            <span className="w-16 shrink-0 text-right font-medium text-zinc-900 dark:text-white">
              {row.points} pts
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500">
        Scoring: points for each distinct problem solved (first Accepted counts).
        Ties break by whoever finished their last solved problem first.
      </p>
    </div>
  )
}
