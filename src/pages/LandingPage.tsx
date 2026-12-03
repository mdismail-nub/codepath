import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ButtonLink } from '../components/Button'
import { ContestCard, ProblemCard } from '../components/Cards'
import { ConfigNotice } from '../components/ConfigNotice'
import { useAuth } from '../contexts/AuthContext'
import { computeDisplayStatus } from '../lib/contests'
import { isFirebaseConfigured } from '../lib/firebase'
import { countDocuments, countPublicContests, countPublishedProblems, fetchContestParticipantCounts, fetchPublicContests, fetchProblems } from '../lib/queries'
import type { Contest, Problem } from '../lib/types'
import { StatCard, Spinner } from '../components/StatCard'

export function LandingPage() {
  const { profile, loading: authLoading } = useAuth()
  const isAdmin = !authLoading && profile?.role === 'admin'
  const [loading, setLoading] = useState(isFirebaseConfigured)
  const [stats, setStats] = useState<{
    users: number | null
    problems: number | null
    contests: number | null
    submissions: number | null
  }>({ users: null, problems: null, contests: null, submissions: null })
  const [problems, setProblems] = useState<Problem[]>([])
  const [contests, setContests] = useState<Contest[]>([])
  const [participantCounts, setParticipantCounts] = useState<Map<string, number>>(
    new Map(),
  )
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isFirebaseConfigured) return
    let cancelled = false
    async function loadPublic() {
      try {
        const [problemsCount, contestsCount, allProblems, allContests] =
          await Promise.all([
            countPublishedProblems().catch(() => null),
            countPublicContests().catch(() => null),
            fetchProblems().catch(() => [] as Problem[]),
            fetchPublicContests().catch(() => [] as Contest[]),
          ])
        if (cancelled) return
        setStats((prev) => ({
          ...prev,
          problems: problemsCount,
          contests: contestsCount,
        }))
        setProblems(allProblems.slice(0, 6))
        setContests(allContests.filter((c) => computeDisplayStatus(c) !== 'ended').slice(0, 3))
      } catch {
        if (!cancelled) setError('Could not load platform data. Check your Firebase setup.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    loadPublic()
    return () => {
      cancelled = true
    }
  }, [])

  // Registered user and global submission counts are admin-only in Firestore rules;
  // only query them once auth confirms the signed-in user has admin role.
  useEffect(() => {
    if (!isFirebaseConfigured) return
    if (!isAdmin) {
      setStats((prev) =>
        prev.users === null && prev.submissions === null
          ? prev
          : { ...prev, users: null, submissions: null },
      )
      return
    }
    let cancelled = false
    Promise.all([
      countDocuments('users').catch(() => null),
      countDocuments('submissions').catch(() => null),
    ]).then(([users, submissionsCount]) => {
      if (cancelled) return
      setStats((prev) => ({
        ...prev,
        users,
        submissions: submissionsCount,
      }))
    })
    return () => {
      cancelled = true
    }
  }, [isAdmin])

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

  return (
    <div>
      {/* Hero */}
      <section className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <div className="mx-auto max-w-7xl px-4 py-20 text-center sm:px-6 lg:px-8 lg:py-28">
          <p className="animate-fade-up text-sm font-semibold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
            Competitive programming, made simple
          </p>
          <h1 className="animate-fade-up mx-auto mt-4 max-w-3xl text-4xl font-bold tracking-tight text-zinc-900 dark:text-white sm:text-5xl lg:text-6xl">
            Your Coding Journey Starts Here.
          </h1>
          <p className="animate-fade-up-delayed mx-auto mt-5 max-w-2xl text-lg text-zinc-500 dark:text-zinc-400">
            CodePath is a clean, focused platform to practice programming problems, join contests,
            and track your progress — whether you are preparing for your first contest or your
            hundredth.
          </p>
          <div className="animate-fade-up-delayed mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <ButtonLink to="/problems" size="lg">
              Explore Problems
            </ButtonLink>
            <ButtonLink to="/contests" variant="outline" size="lg">
              Browse Contests
            </ButtonLink>
          </div>
          <p className="mt-6 text-sm text-zinc-400 dark:text-zinc-500">
            Free to join · No setup required · Works on any device
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <ConfigNotice />
        {error && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
            {error}
          </div>
        )}

        {/* Statistics */}
        <section aria-label="Platform statistics">
          {loading ? (
            <Spinner label="Loading platform statistics…" />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Registered users" value={stats.users === null ? '—' : String(stats.users)} sub="Coders on CodePath" />
              <StatCard label="Problems" value={stats.problems === null ? '—' : String(stats.problems)} sub="Across all difficulties" />
              <StatCard label="Contests" value={stats.contests === null ? '—' : String(stats.contests)} sub="Hosted on the platform" />
              <StatCard label="Submissions" value={stats.submissions === null ? '—' : String(stats.submissions)} sub="And counting" />
            </div>
          )}
          {!isFirebaseConfigured && (
            <p className="mt-3 text-center text-sm text-zinc-400 dark:text-zinc-500">
              Statistics will appear here once Firebase is configured and the seed data is loaded.
            </p>
          )}
        </section>

        {/* Upcoming contests */}
        <section className="mt-16" aria-label="Upcoming contests">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-white">
                Upcoming contests
              </h2>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Test yourself against the clock — and other coders.
              </p>
            </div>
            <Link
              to="/contests"
              className="shrink-0 text-sm font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
            >
              View all contests →
            </Link>
          </div>
          {loading ? (
            <Spinner label="Loading contests…" />
          ) : contests.length === 0 ? (
            <p className="mt-6 rounded-xl border border-dashed border-zinc-300 bg-white px-6 py-10 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
              No upcoming contests yet. Check back soon — or, if you are an admin, create one from
              the admin dashboard.
            </p>
          ) : (
            <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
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

        {/* Featured problems */}
        <section className="mt-16" aria-label="Featured problems">
          <div className="flex items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-white">
                Featured problems
              </h2>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                A good place to start — hand-picked for every level.
              </p>
            </div>
            <Link
              to="/problems"
              className="shrink-0 text-sm font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
            >
              Browse all problems →
            </Link>
          </div>
          {loading ? (
            <Spinner label="Loading problems…" />
          ) : problems.length === 0 ? (
            <p className="mt-6 rounded-xl border border-dashed border-zinc-300 bg-white px-6 py-10 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
              No problems published yet. Run the seed script (see README) to load demonstration
              problems, or create some from the admin dashboard.
            </p>
          ) : (
            <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {problems.map((problem) => (
                <ProblemCard key={problem.id} problem={problem} />
              ))}
            </div>
          )}
        </section>

        {/* How it works */}
        <section className="mt-16" aria-label="How CodePath works">
          <h2 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-white">
            How it works
          </h2>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              {
                step: '1',
                title: 'Create an account',
                text: 'Sign up in seconds with your email. Your progress is saved to your profile from day one.',
              },
              {
                step: '2',
                title: 'Solve problems',
                text: 'Browse the library by difficulty and topic, submit solutions, and watch your acceptance rate grow.',
              },
              {
                step: '3',
                title: 'Compete in contests',
                text: 'Join timed contests, climb the standings, and measure yourself against other participants.',
              },
            ].map((item) => (
              <div
                key={item.step}
                className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-900 text-sm font-semibold text-white dark:bg-white dark:text-zinc-900">
                  {item.step}
                </span>
                <h3 className="mt-4 text-base font-semibold text-zinc-900 dark:text-white">
                  {item.title}
                </h3>
                <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{item.text}</p>
              </div>
            ))}
          </div>
          <p className="mt-8 text-center text-xs text-zinc-400 dark:text-zinc-500">
            Sample problems and contests shown on this page are demonstration content.
          </p>
        </section>
      </div>
    </div>
  )
}
