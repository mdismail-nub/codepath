import { Link } from 'react-router-dom'
import { Badge } from './Badge'
import { ButtonLink } from './Button'
import { EmptyState } from './StatCard'
import { SUBMISSION_STATUS_LABEL } from '../lib/judge'
import type { Submission, SubmissionStatus } from '../lib/types'

function statusTone(status: SubmissionStatus): 'green' | 'amber' | 'red' | 'blue' | 'zinc' {
  switch (status) {
    case 'accepted':
      return 'green'
    case 'pending':
    case 'judging':
      return 'amber'
    case 'wrong-answer':
    case 'time-limit-exceeded':
    case 'memory-limit-exceeded':
    case 'compilation-error':
    case 'runtime-error':
    case 'internal-error':
      return 'red'
    default:
      return 'zinc'
  }
}

function formatTimestamp(createdAt: Submission['createdAt']): {
  display: string
  iso: string | undefined
} {
  if (!createdAt) return { display: 'Pending timestamp', iso: undefined }
  const date = createdAt.toDate()
  return {
    display: date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
    iso: date.toISOString(),
  }
}

export function RecentSubmissionsWidget({ submissions }: { submissions: Submission[] }) {
  const recentFive = submissions.slice(0, 5)

  return (
    <section
      className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900"
      aria-label="Recent Submissions"
    >
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            Recent Submissions
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Status, language, and timestamp for your last 5 code submissions
          </p>
        </div>
        {recentFive.length > 0 && (
          <Link
            to="/submissions"
            className="shrink-0 text-sm font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
          >
            View all →
          </Link>
        )}
      </div>

      {recentFive.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            title="No submissions yet"
            description="Your last 5 code submissions will appear here once you submit a solution."
            action={<ButtonLink to="/problems">Solve a problem</ButtonLink>}
          />
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800">
          {recentFive.map((submission) => {
            const label = SUBMISSION_STATUS_LABEL[submission.status] ?? submission.verdict
            const timestamp = formatTimestamp(submission.createdAt)
            return (
              <li
                key={submission.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-1 last:pb-1"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {submission.problemCode && (
                      <span className="font-mono text-xs text-zinc-400 dark:text-zinc-500">
                        {submission.problemCode}
                      </span>
                    )}
                    <Link
                      to={`/problems/${submission.problemId}`}
                      className="truncate text-sm font-medium text-zinc-900 hover:underline dark:text-white"
                    >
                      {submission.problemTitle}
                    </Link>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {submission.language}
                    </span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={timestamp.iso} title={timestamp.iso}>
                      {timestamp.display}
                    </time>
                    {submission.timeMs != null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{submission.timeMs} ms</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="shrink-0">
                  <Badge tone={statusTone(submission.status)}>{label}</Badge>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
