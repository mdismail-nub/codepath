import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ButtonLink } from '../components/Button'
import { ContestCard, ProblemCard } from '../components/Cards'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner, StatCard } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { fetchContestParticipantCounts, fetchPublicContests, fetchProblems, fetchUserStats, fetchUserSubmissions } from '../lib/queries'
import { SUBMISSION_STATUS_CLASS, SUBMISSION_STATUS_LABEL } from '../lib/judge'
import type { Contest, Problem, Submission } from '../lib/types'

const statusLabel = SUBMISSION_STATUS_LABEL
const statusClass = SUBMISSION_STATUS_CLASS

export function DashboardPage() {
  const { user, profile } = useAuth()
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState({ totalSubmissions: 0, problemsSolved: 0, acceptanceRate: 0 })
  const [recent, setRecent] = useState<Submission[]>([])
  const [contests, setContests] = useState<Contest[]>([])
  const [participantCounts, setParticipantCounts] = useState<Map<string, number>>(
    new Map(),
  )
  const [recommended, setRecommended] = useState<Problem[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!user) return
    const uid = user.uid
    let cancelled = false
    async function load() {
      try {
        // Load each section independently: one failing query (e.g. a
        // permissions or index problem) must not blank the whole dashboard.
        const [userStats, submissions, allContests, allProblems] = await Promise.all([
          fetchUserStats(uid).catch(() => null),
          fetchUserSubmissions(uid, 5).catch(() => null),
          fetchPublicContests().catch(() => [] as Contest[]),
          fetchProblems().catch(() => [] as Problem[]),
        ])
        if (cancelled) return
        if (userStats === null && submissions === null) {
          setError('Could not load your dashboard. Please try again later.')
        }
        if (userStats) setStats(userStats)
        if (submissions) {
          setRecent(submissions)
        }
        const solved = new Set(
          (submissions ?? []).filter((s) => s.status === 'accepted').map((s) => s.problemId),
        )
        setContests(allContests.filter((c) => c.status !== 'ended').slice(0, 3))
        setRecommended(
          allProblems.filter((p) => !solved.has(p.id)).slice(0, 3),
        )
      } catch {
        if (!cancelled) setError('Could not load your dashboard. Please try again later.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [user])

  // Live participant counts, counted from actual registrations (never
  // from a stored counter). Contests whose count cannot be read keep no
  // count on their card rather than a wrong number.
  useEffect(() => {
    if (contests.length === 0) return
    let cancelled = false
    fetchContestParticipantCounts(contests.map((c) => c.id)).then((counts) => {
      if (!cancelled) setParticipantCounts(counts)
    })
    return () => {
      cancelled = true
    }
  }, [contests])

  const firstName = profile?.displayName?.split(' ')[0] ?? 'Coder'

  return (
    <PageContainer>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
            Welcome back, {firstName}
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Here is where you left off. Keep the streak going.
          </p>
        </div>
        <div className="flex gap-2">
          <ButtonLink to="/problems" variant="outline">
            Browse problems
          </ButtonLink>
          <ButtonLink to="/contests">Join a contest</ButtonLink>
        </div>
      </div>

      {error && (
        <p className="mt-6 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {loading ? (
        <Spinner label="Loading your dashboard…" />
      ) : (
        <>
          <div className="mt-8 grid gap-4 sm:grid-cols-3">
            <StatCard label="Problems solved" value={String(stats.problemsSolved)} sub="Unique problems accepted" />
            <StatCard label="Total submissions" value={String(stats.totalSubmissions)} sub="Across all problems" />
            <StatCard label="Acceptance rate" value={`${stats.acceptanceRate}%`} sub="Accepted / total submissions" />
          </div>

          <div className="mt-10 grid gap-10 lg:grid-cols-5">
            <section className="lg:col-span-3" aria-label="Recent submissions">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                Recent submissions
              </h2>
              {recent.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No submissions yet"
                    description="Your submissions will show up here once you solve your first problem."
                    action={<ButtonLink to="/problems">Solve a problem</ButtonLink>}
                  />
                </div>
              ) : (
                <ul className="mt-4 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
                  {recent.map((submission) => (
                    <li key={submission.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                      <div className="min-w-0">
                        <Link
                          to={`/problems/${submission.problemId}`}
                          className="block truncate text-sm font-medium text-zinc-900 hover:underline dark:text-white"
                        >
                          {submission.problemTitle}
                        </Link>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          {submission.language} ·{' '}
                          {submission.createdAt?.toDate().toLocaleDateString() ?? '—'}
                        </p>
                      </div>
                      <span className={`shrink-0 text-sm font-medium ${statusClass[submission.status]}`}>
                        {statusLabel[submission.status]}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {recent.length > 0 && (
                <Link to="/submissions" className="mt-3 inline-block text-sm font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white">
                  View full submission history →
                </Link>
              )}
            </section>

            <section className="lg:col-span-2" aria-label="Upcoming contests">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                Upcoming contests
              </h2>
              {contests.length === 0 ? (
                <p className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white px-5 py-8 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
                  No upcoming contests right now.
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  {contests.map((contest) => (
                    <ContestCard
                      key={contest.id}
                      contest={contest}
                      participantCount={participantCounts.get(contest.id) ?? null}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>

          <section className="mt-10" aria-label="Recommended problems">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              Recommended for you
            </h2>
            {recommended.length === 0 ? (
              <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
                You have solved everything available — nice work! New problems are added regularly.
              </p>
            ) : (
              <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {recommended.map((problem) => (
                  <ProblemCard key={problem.id} problem={problem} />
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </PageContainer>
  )
}
