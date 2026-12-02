import { describeScoring, scoringConfigFor } from '../lib/scoring'
import type {
  ContestProblemEntry,
  ScoringConfig,
  StandingRow,
} from '../lib/types'

/**
 * Contest standings table, shared by the admin contest dashboard, the
 * participant contest page, and the contest workspace.
 *
 * Columns: rank, participant, solved, penalty (ICPC) or points, then one
 * column per problem letter — ✓ with the minutes to the first Accepted
 * for solved problems, the attempt count for attempted ones, — for
 * untouched ones. The scoring rule is printed underneath, so the table
 * is self-explanatory wherever it appears.
 *
 * Rows come from the server-computed `contestStandings` document (the
 * judge function rewrites it after every judged contest submission), or
 * from the client-side scoring engine with the same shape — the table
 * does not care which produced them.
 */
export function StandingsTable({
  rows,
  problems,
  scoring,
  highlightUserId,
  emptyMessage = 'No participants yet. Standings will appear here once the contest starts and participants submit solutions.',
}: {
  rows: StandingRow[]
  problems: ContestProblemEntry[]
  scoring?: ScoringConfig | null
  highlightUserId?: string | null
  emptyMessage?: string
}) {
  const config = scoringConfigFor({ scoring: scoring ?? undefined })
  const sortedProblems = [...problems].sort((a, b) => a.order - b.order)

  if (rows.length === 0) {
    return <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">{emptyMessage}</p>
  }

  return (
    <div>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              <th className="py-2 pr-2 font-medium">#</th>
              <th className="py-2 pr-2 font-medium">Participant</th>
              <th className="py-2 pr-2 text-right font-medium">Solved</th>
              {config.type === 'icpc' ? (
                <th className="py-2 pr-2 text-right font-medium">Penalty</th>
              ) : (
                <th className="py-2 pr-2 text-right font-medium">Points</th>
              )}
              {sortedProblems.map((problem) => (
                <th key={problem.problemId} className="py-2 text-center font-medium">
                  {problem.letter}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const isYou = highlightUserId === row.userId
              return (
                <tr
                  key={row.userId}
                  className={`border-b border-zinc-100 dark:border-zinc-800 ${
                    isYou ? 'bg-emerald-50 dark:bg-emerald-950' : ''
                  }`}
                >
                  <td className="py-2.5 pr-2 text-zinc-500 dark:text-zinc-400">
                    {index + 1}
                  </td>
                  <td className="py-2.5 pr-2 font-medium text-zinc-900 dark:text-white">
                    {row.displayName}
                    {isYou && (
                      <span className="ml-2 text-xs font-normal text-emerald-700 dark:text-emerald-300">
                        (you)
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-2 text-right text-zinc-900 dark:text-white">
                    {row.solvedCount}
                  </td>
                  <td className="py-2.5 pr-2 text-right font-medium text-zinc-900 dark:text-white">
                    {config.type === 'icpc' ? `${row.penaltyMinutes}m` : `${row.points} pts`}
                  </td>
                  {sortedProblems.map((problem) => {
                    const cell = row.problems[problem.problemId]
                    return (
                      <td
                        key={problem.problemId}
                        className="py-2.5 text-center"
                        title={
                          cell?.status === 'solved'
                            ? `Solved in ${cell.acMinutes}m${cell.wrongBeforeAc > 0 ? ` after ${cell.wrongBeforeAc} wrong ${cell.wrongBeforeAc === 1 ? 'attempt' : 'attempts'}` : ''}`
                            : cell?.status === 'attempted'
                              ? `${cell.attempts} ${cell.attempts === 1 ? 'attempt' : 'attempts'}, not solved yet`
                              : 'Not attempted'
                        }
                      >
                        {cell?.status === 'solved' ? (
                          <span className="font-medium text-emerald-700 dark:text-emerald-300">
                            ✓{cell.acMinutes !== null ? ` ${cell.acMinutes}m` : ''}
                          </span>
                        ) : cell?.status === 'attempted' ? (
                          <span className="font-medium text-red-700 dark:text-red-300">
                            {cell.attempts}
                          </span>
                        ) : (
                          <span className="text-zinc-300 dark:text-zinc-600">—</span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500">
        {describeScoring(config)}
      </p>
    </div>
  )
}
