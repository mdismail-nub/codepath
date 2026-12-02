import { addDoc, collection, serverTimestamp, Timestamp } from 'firebase/firestore'
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner, StatCard } from '../components/StatCard'
import { db } from '../lib/firebase'
import { countDocuments, fetchRecentSubmissions } from '../lib/queries'
import type { Submission } from '../lib/types'
import { AdminProblemsPage } from './AdminProblemsPage'

type Tab = 'overview' | 'problems' | 'new-contest'

export function AdminDashboard() {
  const [tab, setTab] = useState<Tab>('overview')
  const [loading, setLoading] = useState(true)
  const [counts, setCounts] = useState({ users: 0, problems: 0, contests: 0, submissions: 0 })
  const [recent, setRecent] = useState<Submission[]>([])
  const [error, setError] = useState<string | null>(null)

  const refresh = async () => {
    try {
      const [users, problems, contests, submissions, recentSubmissions] = await Promise.all([
        countDocuments('users'),
        countDocuments('problems'),
        countDocuments('contests'),
        countDocuments('submissions'),
        fetchRecentSubmissions(8),
      ])
      setCounts({ users, problems, contests, submissions })
      setRecent(recentSubmissions)
    } catch {
      setError('Could not load platform statistics.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  return (
    <PageContainer>
      <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
        Admin dashboard
      </h1>
      <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Manage problems, contests, participants, and submissions.
      </p>

      <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Admin sections">
        {(
          [
            ['overview', 'Overview'],
            ['problems', 'Problems'],
            ['new-contest', 'Create contest'],
          ] as [Tab, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
              tab === value
                ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p className="mt-6 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {tab === 'overview' && (
        <div className="mt-6">
          {loading ? (
            <Spinner label="Loading platform statistics…" />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard label="Registered users" value={String(counts.users)} />
                <StatCard label="Problems" value={String(counts.problems)} />
                <StatCard label="Contests" value={String(counts.contests)} />
                <StatCard label="Submissions" value={String(counts.submissions)} />
              </div>

              <section className="mt-10" aria-label="Recent platform activity">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                  Recent platform activity
                </h2>
                {recent.length === 0 ? (
                  <div className="mt-4">
                    <EmptyState
                      title="No activity yet"
                      description="Submissions will appear here as participants start solving problems."
                    />
                  </div>
                ) : (
                  <ul className="mt-4 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
                    {recent.map((submission) => (
                      <li key={submission.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-zinc-900 dark:text-white">
                            {submission.problemTitle}
                          </p>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            {submission.language} ·{' '}
                            {submission.createdAt?.toDate().toLocaleString() ?? '—'}
                          </p>
                        </div>
                        <span className="shrink-0 text-sm text-zinc-500 dark:text-zinc-400">
                          {submission.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {tab === 'problems' && (
        <div className="mt-6">
          <AdminProblemsPage />
        </div>
      )}
      {tab === 'new-contest' && <CreateContestForm onCreated={refresh} />}
    </PageContainer>
  )
}

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700'

function CreateContestForm({ onCreated }: { onCreated: () => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [startAt, setStartAt] = useState('')
  const [endAt, setEndAt] = useState('')
  const [durationMinutes, setDurationMinutes] = useState(120)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setMessage(null)
    if (!startAt || !endAt) {
      setError('Please choose a start and end time.')
      return
    }
    if (new Date(endAt) <= new Date(startAt)) {
      setError('The end time must be after the start time.')
      return
    }
    setSubmitting(true)
    try {
      await addDoc(collection(db, 'contests'), {
        title: title.trim(),
        description: description.trim(),
        status: new Date(startAt) > new Date() ? 'upcoming' : 'running',
        startAt: Timestamp.fromDate(new Date(startAt)),
        endAt: Timestamp.fromDate(new Date(endAt)),
        durationMinutes,
        participantCount: 0,
        problemIds: [],
        isDemo: false,
        createdAt: serverTimestamp(),
      })
      setMessage(`Contest “${title.trim()}” created.`)
      setTitle('')
      setDescription('')
      setStartAt('')
      setEndAt('')
      onCreated()
    } catch {
      setError('Could not create the contest. Check your permissions and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-6 max-w-2xl rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Create a contest</h2>
      <div className="mt-4 space-y-4">
        <div>
          <label htmlFor="contest-title" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">Title</label>
          <input id="contest-title" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="CodePath Weekly #1" className={inputClass} />
        </div>
        <div>
          <label htmlFor="contest-description" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">Description</label>
          <textarea id="contest-description" rows={4} required value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this contest about?" className={inputClass} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="contest-start" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">Start time</label>
            <input id="contest-start" type="datetime-local" required value={startAt} onChange={(e) => setStartAt(e.target.value)} className={inputClass} />
          </div>
          <div>
            <label htmlFor="contest-end" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">End time</label>
            <input id="contest-end" type="datetime-local" required value={endAt} onChange={(e) => setEndAt(e.target.value)} className={inputClass} />
          </div>
        </div>
        <div>
          <label htmlFor="contest-duration" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">Duration (minutes)</label>
          <input id="contest-duration" type="number" min={15} step={15} required value={durationMinutes} onChange={(e) => setDurationMinutes(Number(e.target.value))} className={inputClass} />
        </div>
        {message && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">{message}</p>}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}
        <Button type="submit" disabled={submitting}>{submitting ? 'Creating…' : 'Create contest'}</Button>
        <p className="text-xs text-zinc-400 dark:text-zinc-500">
          Problems are attached to a contest in a later phase; for now contests are created with
          an empty problem list.
        </p>
      </div>
    </form>
  )
}
