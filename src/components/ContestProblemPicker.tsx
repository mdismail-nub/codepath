import { Timestamp } from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { dhakaWallToDate, toDatetimeLocalDhaka } from '../lib/time'
import { fetchAllProblems } from '../lib/queries'
import { letterForIndex, normalizeContestProblems, type ContestProblemDraft } from '../lib/contests'
import type { Problem } from '../lib/types'
import { Badge } from './Badge'
import { Button } from './Button'
import { ProblemForm } from './ProblemForm'
import { Spinner } from './StatCard'

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700'
const labelClass = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300'

/**
 * Pick problems for a contest: search the problem library, add published
 * (or draft) problems, and set each one's contest points, order, and
 * optional unlock time. Letters (A, B, C, …) are assigned automatically
 * from the order. "Create new problem" reuses the existing ProblemForm in
 * a modal — its logic is not duplicated here.
 */
export function ContestProblemPicker({
  entries,
  onChange,
}: {
  entries: ContestProblemDraft[]
  onChange: (entries: ContestProblemDraft[]) => void
}) {
  const [problems, setProblems] = useState<Problem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)

  const refresh = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      setProblems(await fetchAllProblems())
    } catch {
      setLoadError('Could not load problems.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const problemsById = useMemo(() => new Map(problems.map((p) => [p.id, p])), [problems])
  const addedIds = useMemo(() => new Set(entries.map((e) => e.problemId)), [entries])

  const query = search.trim().toLowerCase()
  const candidates = problems.filter(
    (problem) =>
      !addedIds.has(problem.id) &&
      (query.length === 0 ||
        problem.title.toLowerCase().includes(query) ||
        problem.problemCode.toLowerCase().includes(query)),
  )

  const normalized = useMemo(
    () => normalizeContestProblems(entries, problemsById),
    [entries, problemsById],
  )

  const update = (next: ContestProblemDraft[]) => {
    onChange(normalizeContestProblems(next, problemsById))
  }

  const addProblem = (problem: Problem) => {
    update([
      ...entries,
      {
        problemId: problem.id,
        points: problem.points,
        order: entries.length,
        availableAt: null,
      },
    ])
  }

  const removeEntry = (problemId: string) => {
    update(entries.filter((e) => e.problemId !== problemId))
  }

  const moveEntry = (problemId: string, direction: -1 | 1) => {
    const sorted = [...normalized].sort((a, b) => a.order - b.order)
    const index = sorted.findIndex((e) => e.problemId === problemId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= sorted.length) return
    const next = [...sorted]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    update(next.map((e, i) => ({ ...e, order: i })))
  }

  const setPoints = (problemId: string, points: number) => {
    update(entries.map((e) => (e.problemId === problemId ? { ...e, points } : e)))
  }

  const setAvailableAt = (problemId: string, value: string) => {
    const date = value ? dhakaWallToDate(value) : null
    update(
      entries.map((e) =>
        e.problemId === problemId
          ? { ...e, availableAt: date ? Timestamp.fromDate(date) : null }
          : e,
      ),
    )
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
            Problems ({normalized.length})
          </h3>
          <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
            Letters are assigned automatically (A, B, C…) in list order. Points
            default to the problem&apos;s points and can be changed per contest.
            An unlock time keeps a problem hidden until then (Asia/Dhaka).
          </p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => setCreating(true)}>
          + Create new problem
        </Button>
      </div>

      {normalized.length > 0 && (
        <ul className="mt-4 space-y-3">
          {normalized.map((entry) => {
            const problem = problemsById.get(entry.problemId)
            return (
              <li
                key={entry.problemId}
                className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-sm font-bold text-white dark:bg-white dark:text-zinc-900">
                      {entry.letter}
                    </span>
                    <div>
                      <p className="text-sm font-medium text-zinc-900 dark:text-white">
                        {problem?.title ?? entry.problemId}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-zinc-400 dark:text-zinc-500">
                        {problem?.problemCode ?? ''} · {problem?.difficulty ?? ''}
                        {problem && problem.status !== 'published' && (
                          <span className="ml-2">
                            <Badge tone="amber">{problem.status}</Badge>
                          </span>
                        )}
                      </p>
                      {problem && problem.status !== 'published' && (
                        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                          Draft problems are hidden from participants until published.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={entry.order === 0}
                      onClick={() => moveEntry(entry.problemId, -1)}
                      aria-label={`Move ${problem?.title ?? entry.problemId} up`}
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={entry.order === normalized.length - 1}
                      onClick={() => moveEntry(entry.problemId, 1)}
                      aria-label={`Move ${problem?.title ?? entry.problemId} down`}
                    >
                      ↓
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeEntry(entry.problemId)}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass} htmlFor={`cp-points-${entry.problemId}`}>
                      Points
                    </label>
                    <input
                      id={`cp-points-${entry.problemId}`}
                      type="number"
                      min={0}
                      step={10}
                      value={entry.points}
                      onChange={(e) => setPoints(entry.problemId, Number(e.target.value))}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label className={labelClass} htmlFor={`cp-unlock-${entry.problemId}`}>
                      Unlock time (optional, Asia/Dhaka)
                    </label>
                    <input
                      id={`cp-unlock-${entry.problemId}`}
                      type="datetime-local"
                      value={toDatetimeLocalDhaka(entry.availableAt)}
                      onChange={(e) => setAvailableAt(entry.problemId, e.target.value)}
                      className={inputClass}
                    />
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <div className="mt-5">
        <label className={labelClass} htmlFor="cp-search">
          Add a problem
        </label>
        <input
          id="cp-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by title or problem ID (e.g. CP-1002)…"
          className={inputClass}
        />
        {loading ? (
          <Spinner label="Loading problems…" />
        ) : loadError ? (
          <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
            {loadError}
          </p>
        ) : candidates.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
            {query ? 'No matching problems.' : 'All problems are already in this contest.'}
          </p>
        ) : (
          <ul className="mt-2 max-h-64 divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {candidates.slice(0, 20).map((problem) => (
              <li key={problem.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900 dark:text-white">
                    {letterForIndex(normalized.length)} · {problem.title}
                  </p>
                  <p className="font-mono text-xs text-zinc-400 dark:text-zinc-500">
                    {problem.problemCode} · {problem.difficulty} · {problem.points} pts ·{' '}
                    {problem.status}
                  </p>
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={() => addProblem(problem)}>
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {creating && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-zinc-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create a new problem"
        >
          <div className="my-8 w-full max-w-3xl">
            <ProblemForm
              onSaved={() => {
                setCreating(false)
                refresh()
              }}
              onCancel={() => setCreating(false)}
            />
          </div>
        </div>
      )}
    </div>
  )
}
