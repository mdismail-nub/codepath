import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { ConfigNotice } from '../components/ConfigNotice'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { isFirebaseConfigured } from '../lib/firebase'
import { fetchAllProblems, fetchProblems, fetchUserProblemProgress } from '../lib/queries'
import type { Difficulty, Problem, ProblemStatus } from '../lib/types'

type DifficultyFilter = 'All' | Difficulty
type StatusFilter = 'All' | ProblemStatus
type SortKey = 'newest' | 'title' | 'difficulty' | 'acceptance' | 'submissions'

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'newest', label: 'Newest first' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'difficulty', label: 'Difficulty (Easy → Hard)' },
  { value: 'acceptance', label: 'Acceptance rate (high → low)' },
  { value: 'submissions', label: 'Most submissions' },
]

const DIFFICULTY_RANK: Record<Difficulty, number> = { Easy: 0, Medium: 1, Hard: 2 }

const difficultyTone = {
  Easy: 'green',
  Medium: 'amber',
  Hard: 'red',
} as const

const statusTone = {
  draft: 'amber',
  published: 'green',
  unpublished: 'zinc',
} as const

const PAGE_SIZE = 10

export function ProblemsPage() {
  const { user, profile } = useAuth()
  const isAdmin = profile?.role === 'admin'

  const [problems, setProblems] = useState<Problem[]>([])
  const [loading, setLoading] = useState(isFirebaseConfigured)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [difficulty, setDifficulty] = useState<DifficultyFilter>('All')
  const [tag, setTag] = useState('All')
  const [status, setStatus] = useState<StatusFilter>('All')
  const [sort, setSort] = useState<SortKey>('newest')
  const [page, setPage] = useState(1)
  const [solved, setSolved] = useState<Set<string>>(new Set())
  const [attempted, setAttempted] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!isFirebaseConfigured) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    // Admins see every problem (including drafts); everyone else sees only
    // published ones.
    ;(isAdmin ? fetchAllProblems() : fetchProblems())
      .then((data) => {
        if (!cancelled) setProblems(data)
      })
      .catch(() => {
        if (!cancelled) setError('Could not load problems. Check your Firebase setup and try again.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isAdmin])

  useEffect(() => {
    if (!user) {
      setSolved(new Set())
      setAttempted(new Set())
      return
    }
    let cancelled = false
    fetchUserProblemProgress(user.uid)
      .then((progress) => {
        if (!cancelled) {
          setSolved(progress.solved)
          setAttempted(progress.attempted)
        }
      })
      .catch(() => {
        // Solved status is a nicety — the library still works without it.
      })
    return () => {
      cancelled = true
    }
  }, [user])

  const tags = useMemo(() => {
    const all = new Set<string>()
    problems.forEach((p) => p.tags.forEach((t) => all.add(t)))
    return ['All', ...Array.from(all).sort()]
  }, [problems])

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const list = problems.filter((p) => {
      if (difficulty !== 'All' && p.difficulty !== difficulty) return false
      if (tag !== 'All' && !p.tags.includes(tag)) return false
      if (isAdmin && status !== 'All' && p.status !== status) return false
      if (
        needle &&
        !`${p.title} ${p.problemCode} ${p.slug}`.toLowerCase().includes(needle)
      )
        return false
      return true
    })
    const sorted = [...list]
    switch (sort) {
      case 'title':
        sorted.sort((a, b) => a.title.localeCompare(b.title))
        break
      case 'difficulty':
        sorted.sort((a, b) => DIFFICULTY_RANK[a.difficulty] - DIFFICULTY_RANK[b.difficulty])
        break
      case 'acceptance':
        sorted.sort((a, b) => b.acceptanceRate - a.acceptanceRate)
        break
      case 'submissions':
        sorted.sort((a, b) => b.totalSubmissions - a.totalSubmissions)
        break
      case 'newest':
      default:
        sorted.sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0))
        break
    }
    return sorted
  }, [problems, search, difficulty, tag, status, sort, isAdmin])

  // Keep the page in range whenever the filters change the result set.
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount)
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const resetPage = () => setPage(1)

  return (
    <PageContainer>
      <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
        Problem library
      </h1>
      <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Search and filter problems by difficulty and topic. Problems marked “Demo data” are
        seeded demonstration content.
        {isAdmin && ' As an admin you can see drafts and unpublished problems too.'}
      </p>

      <div className="mt-6">
        <ConfigNotice />
      </div>

      <div className="mt-6 flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              resetPage()
            }}
            placeholder="Search by title or problem ID (e.g. CP-1001)…"
            aria-label="Search problems by title or ID"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white dark:focus:ring-zinc-700 sm:max-w-sm"
          />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            aria-label="Sort problems"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-white sm:w-auto"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            value={tag}
            onChange={(e) => {
              setTag(e.target.value)
              resetPage()
            }}
            aria-label="Filter by topic"
            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-white sm:w-auto"
          >
            {tags.map((t) => (
              <option key={t} value={t}>
                {t === 'All' ? 'All topics' : t}
              </option>
            ))}
          </select>
          {isAdmin && (
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as StatusFilter)
                resetPage()
              }}
              aria-label="Filter by status"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-white sm:w-auto"
            >
              <option value="All">All statuses</option>
              <option value="published">Published</option>
              <option value="draft">Draft</option>
              <option value="unpublished">Unpublished</option>
            </select>
          )}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by difficulty">
          {(['All', 'Easy', 'Medium', 'Hard'] as DifficultyFilter[]).map((level) => (
            <button
              key={level}
              type="button"
              onClick={() => {
                setDifficulty(level)
                resetPage()
              }}
              aria-pressed={difficulty === level}
              className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                difficulty === level
                  ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                  : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700'
              }`}
            >
              {level}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="mt-6 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {loading ? (
        <Spinner label="Loading problems…" />
      ) : filtered.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No problems match your filters"
            description="Try a different search term or clear the difficulty and topic filters."
          />
        </div>
      ) : (
        <>
          <p className="mt-6 text-sm text-zinc-500 dark:text-zinc-400">
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of{' '}
            {filtered.length} problems
          </p>
          <div className="mt-3 overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <th className="px-4 py-3 font-medium">ID</th>
                  <th className="px-4 py-3 font-medium">Title</th>
                  <th className="px-4 py-3 font-medium">Difficulty</th>
                  <th className="px-4 py-3 font-medium">Tags</th>
                  <th className="px-4 py-3 font-medium">Acceptance</th>
                  <th className="px-4 py-3 font-medium">Submissions</th>
                  {isAdmin && <th className="px-4 py-3 font-medium">Status</th>}
                  <th className="px-4 py-3 font-medium">Solved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {pageItems.map((problem) => (
                  <tr key={problem.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                      {problem.problemCode}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        to={`/problems/${problem.id}`}
                        className="font-medium text-zinc-900 hover:underline dark:text-white"
                      >
                        {problem.title}
                      </Link>
                      {problem.isDemo && (
                        <span className="ml-2">
                          <DemoBadge />
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={difficultyTone[problem.difficulty]}>{problem.difficulty}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        {problem.tags.slice(0, 3).join(', ')}
                        {problem.tags.length > 3 ? ` +${problem.tags.length - 3}` : ''}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                      {problem.acceptanceRate}%
                    </td>
                    <td className="px-4 py-3 text-zinc-700 dark:text-zinc-300">
                      {problem.totalSubmissions}
                    </td>
                    {isAdmin && (
                      <td className="px-4 py-3">
                        <Badge tone={statusTone[problem.status]}>{problem.status}</Badge>
                      </td>
                    )}
                    <td className="whitespace-nowrap px-4 py-3">
                      {!user ? (
                        <span className="text-zinc-400 dark:text-zinc-500">—</span>
                      ) : solved.has(problem.id) ? (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          ✓ Solved
                        </span>
                      ) : attempted.has(problem.id) ? (
                        <span className="text-amber-600 dark:text-amber-400">Attempted</span>
                      ) : (
                        <span className="text-zinc-400 dark:text-zinc-500">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {pageCount > 1 && (
            <nav className="mt-4 flex flex-wrap items-center justify-center gap-1" aria-label="Pagination">
              <button
                type="button"
                onClick={() => setPage(safePage - 1)}
                disabled={safePage === 1}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-600 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                ← Previous
              </button>
              {Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setPage(n)}
                  aria-current={n === safePage ? 'page' : undefined}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                    n === safePage
                      ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                      : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {n}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPage(safePage + 1)}
                disabled={safePage === pageCount}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-600 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Next →
              </button>
            </nav>
          )}
        </>
      )}
    </PageContainer>
  )
}
