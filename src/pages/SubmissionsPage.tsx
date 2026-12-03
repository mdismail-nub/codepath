import Editor from '@monaco-editor/react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../components/Badge'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../contexts/ThemeContext'
import {
  SUBMISSION_STATUS_CLASS,
  SUBMISSION_STATUS_LABEL,
} from '../lib/judge'
import { getLanguage } from '../lib/languages'
import { fetchUserSubmissions } from '../lib/queries'
import type { Submission, SubmissionStatus } from '../lib/types'

function formatDate(createdAt: Submission['createdAt']): string {
  if (!createdAt) return '—'
  return createdAt.toDate().toLocaleString()
}

export function SubmissionsPage() {
  const { user } = useAuth()
  const { theme } = useTheme()
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [verdictFilter, setVerdictFilter] = useState<'all' | SubmissionStatus>('all')
  const [problemFilter, setProblemFilter] = useState<string>('all')
  const [expandedId, setExpandedId] = useState<string | null>(null)

  useEffect(() => {
    if (!user) return
    let cancelled = false
    fetchUserSubmissions(user.uid, 100)
      .then((rows) => {
        if (!cancelled) setSubmissions(rows)
      })
      .catch(() => {
        if (!cancelled) setError('Could not load your submissions. Please try again later.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [user])

  const problems = useMemo(() => {
    const map = new Map<string, string>()
    for (const s of submissions) {
      map.set(s.problemId, s.problemTitle)
    }
    return [...map.entries()].map(([id, title]) => ({ id, title }))
  }, [submissions])

  const filtered = useMemo(
    () =>
      submissions.filter(
        (s) =>
          (verdictFilter === 'all' || s.status === verdictFilter) &&
          (problemFilter === 'all' || s.problemId === problemFilter),
      ),
    [submissions, verdictFilter, problemFilter],
  )

  if (loading) {
    return (
      <PageContainer>
        <Spinner label="Loading submissions…" />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
        My submissions
      </h1>
      <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Every solution you have submitted, with its genuine verdict from the judge.
      </p>

      {error && (
        <p role="alert" className="mt-6 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {submissions.length === 0 && !error ? (
        <div className="mt-6">
          <EmptyState
            title="No submissions yet"
            description="Solve a problem and submit your code — your history will appear here."
            action={
              <Link
                to="/problems"
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-white dark:text-zinc-900"
              >
                Browse problems
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <div className="min-w-0">
              <label htmlFor="verdict-filter" className="block text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Verdict
              </label>
              <select
                id="verdict-filter"
                value={verdictFilter}
                onChange={(e) => setVerdictFilter(e.target.value as typeof verdictFilter)}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-white sm:w-auto"
              >
                <option value="all">All verdicts</option>
                {(Object.keys(SUBMISSION_STATUS_LABEL) as SubmissionStatus[]).map((status) => (
                  <option key={status} value={status}>
                    {SUBMISSION_STATUS_LABEL[status]}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="problem-filter" className="block text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Problem
              </label>
              <select
                id="problem-filter"
                value={problemFilter}
                onChange={(e) => setProblemFilter(e.target.value)}
                className="mt-1 w-full max-w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-white sm:w-auto sm:max-w-xs"
              >
                <option value="all">All problems</option>
                {problems.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filtered.length === 0 ? (
            <p className="mt-6 rounded-xl border border-dashed border-zinc-300 bg-white px-6 py-10 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400">
              No submissions match these filters.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {filtered.map((s) => {
                const expanded = expandedId === s.id
                const monacoLanguage = s.languageKey
                  ? getLanguage(s.languageKey).monacoLanguage
                  : 'plaintext'
                return (
                  <li
                    key={s.id}
                    className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : s.id)}
                      className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-5 py-4 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                      aria-expanded={expanded}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-zinc-900 dark:text-white">
                          {s.problemTitle}
                        </span>
                        <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                          {s.problemCode ? `${s.problemCode} · ` : ''}
                          {s.language} · {formatDate(s.createdAt)}
                        </span>
                      </span>
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        {s.timeMs != null ? `${s.timeMs} ms` : '—'}
                        {s.memoryKb != null ? ` · ${Math.round(s.memoryKb / 1024)} MB` : ''}
                        {s.passedCases != null && s.totalCases != null
                          ? ` · ${s.passedCases}/${s.totalCases} cases`
                          : ''}
                        {s.score != null ? ` · ${s.score} pts` : ''}
                      </span>
                      <span
                        className={`shrink-0 text-sm font-medium ${SUBMISSION_STATUS_CLASS[s.status]}`}
                      >
                        {SUBMISSION_STATUS_LABEL[s.status]}
                      </span>
                      <span className="text-xs text-zinc-400 dark:text-zinc-500">
                        {expanded ? '▲ Hide code' : '▼ View code'}
                      </span>
                    </button>
                    {expanded && (
                      <div className="border-t border-zinc-200 px-5 py-4 dark:border-zinc-800">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <Badge tone={s.status === 'accepted' ? 'green' : 'zinc'}>
                            {SUBMISSION_STATUS_LABEL[s.status]}
                          </Badge>
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            Submission ID <span className="font-mono">{s.id}</span>
                          </span>
                          <Link
                            to={`/problems/${s.problemId}`}
                            className="text-xs font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
                          >
                            Open problem →
                          </Link>
                        </div>
                        {s.error && (
                          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                            {s.error}
                          </p>
                        )}
                        <div className="mt-3 overflow-hidden rounded-lg border border-zinc-300 dark:border-zinc-700">
                          <Editor
                            height={320}
                            language={monacoLanguage}
                            value={s.code}
                            theme={theme === 'dark' ? 'vs-dark' : 'light'}
                            options={{
                              readOnly: true,
                              minimap: { enabled: false },
                              fontSize: 13,
                              lineNumbers: 'on',
                              wordWrap: 'on',
                              scrollBeyondLastLine: false,
                              automaticLayout: true,
                            }}
                          />
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </PageContainer>
  )
}
