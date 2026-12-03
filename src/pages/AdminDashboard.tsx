import { useEffect, useState } from 'react'
import { Badge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { ContestWizard } from '../components/ContestWizard'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner, StatCard } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { computeDisplayStatus, copyText, getLifecycle } from '../lib/contests'
import { countDocuments, fetchContests, fetchRecentSubmissions } from '../lib/queries'
import { seedDemoContent } from '../lib/seedDemo'
import { formatDhaka } from '../lib/time'
import type { Contest, Submission } from '../lib/types'
import { AdminProblemsPage } from './AdminProblemsPage'

type Tab = 'overview' | 'problems' | 'contests' | 'new-contest'

const statusTone = {
  upcoming: 'blue',
  running: 'green',
  ended: 'zinc',
} as const

const lifecycleTone = {
  draft: 'amber',
  published: 'green',
  cancelled: 'red',
} as const

export function AdminDashboard() {
  const { user } = useAuth()
  const [tab, setTab] = useState<Tab>('overview')
  const [loading, setLoading] = useState(true)
  const [counts, setCounts] = useState({ users: 0, problems: 0, contests: 0, submissions: 0 })
  const [recent, setRecent] = useState<Submission[]>([])
  const [error, setError] = useState<string | null>(null)
  const [seedMessage, setSeedMessage] = useState<string | null>(null)
  const [seeding, setSeeding] = useState(false)
  const [created, setCreated] = useState<{ accessCode?: string; inviteUrl: string } | null>(null)
  const [createdTitle, setCreatedTitle] = useState('')
  const [copied, setCopied] = useState<string | null>(null)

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

  const handleCopy = async (key: string, text: string) => {
    if (await copyText(text)) {
      setCopied(key)
      window.setTimeout(() => setCopied(null), 2000)
    }
  }

  const handleLoadDemo = async () => {
    setError(null)
    setSeedMessage(null)
    setSeeding(true)
    try {
      const result = await seedDemoContent(user?.uid ?? null)
      setSeedMessage(
        `Loaded ${result.problemsCount} demo problems and ${result.contestsCount} demo contests.`,
      )
      await refresh()
    } catch {
      setError('Could not load demo data. Check your admin permissions and try again.')
    } finally {
      setSeeding(false)
    }
  }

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
            ['contests', 'Contests'],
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

              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-zinc-900">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-white">
                    Starter demonstration content
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Load sample problems (with hidden test cases) and contests marked with a Demo badge. Safe to re-run anytime.
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void handleLoadDemo()} disabled={seeding}>
                  {seeding ? 'Loading demo data…' : 'Load demo problems & contests'}
                </Button>
              </div>

              {seedMessage && (
                <p role="status" className="mt-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                  {seedMessage}
                </p>
              )}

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
                      <li key={submission.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 sm:gap-4">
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

      {tab === 'contests' && (
        <div className="mt-6">
          <AdminContestList onCreate={() => setTab('new-contest')} />
        </div>
      )}

      {tab === 'new-contest' && (
        <div className="mt-6 max-w-3xl">
          {created ? (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-6 dark:border-emerald-800 dark:bg-emerald-950">
              <h2 className="text-lg font-semibold text-emerald-800 dark:text-emerald-200">
                Contest “{createdTitle}” created
              </h2>
              <p className="mt-1 text-sm text-emerald-700 dark:text-emerald-300">
                Share the invitation link with participants. They log in or
                register, then join from the contest page.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-lg bg-white px-3 py-2 font-mono text-xs text-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
                  {created.inviteUrl}
                </code>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCopy('link', created.inviteUrl)}
                >
                  {copied === 'link' ? 'Copied ✓' : 'Copy invitation link'}
                </Button>
              </div>
              {created.accessCode && (
                <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">
                    Access code — shown once
                  </p>
                  <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
                    Save this code somewhere safe. It cannot be recovered later
                    — only its hash is stored. The invitation link above
                    already includes it.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <code className="rounded-lg bg-white px-4 py-2 font-mono text-lg font-bold tracking-widest text-zinc-900 dark:bg-zinc-900 dark:text-white">
                      {created.accessCode}
                    </code>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleCopy('code', created.accessCode as string)}
                    >
                      {copied === 'code' ? 'Copied ✓' : 'Copy code'}
                    </Button>
                  </div>
                </div>
              )}
              <div className="mt-5 flex flex-wrap gap-2">
                <Button onClick={() => setTab('contests')}>Manage contests</Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    setCreated(null)
                    setCreatedTitle('')
                  }}
                >
                  Create another contest
                </Button>
              </div>
            </div>
          ) : (
            <ContestWizard
              onSaved={(_contestId, createdInfo, title) => {
                setCreated(createdInfo)
                setCreatedTitle(title ?? '')
                refresh()
              }}
              onCancel={() => setTab('contests')}
            />
          )}
        </div>
      )}
    </PageContainer>
  )
}

function AdminContestList({ onCreate }: { onCreate: () => void }) {
  const [contests, setContests] = useState<Contest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchContests()
      .then((data) => {
        if (!cancelled) setContests(data)
      })
      .catch(() => {
        if (!cancelled) setError('Could not load contests.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Contests</h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Drafts are visible only to admins. Publish a contest to let
            participants join it.
          </p>
        </div>
        <Button onClick={onCreate}>+ New contest</Button>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      {loading ? (
        <Spinner label="Loading contests…" />
      ) : contests.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No contests yet"
            description="Create your first contest — the wizard walks you through details, schedule, problems, and access."
            action={<Button onClick={onCreate}>+ New contest</Button>}
          />
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {contests.map((contest) => {
            const displayStatus = computeDisplayStatus(contest)
            const lifecycle = getLifecycle(contest)
            return (
              <li
                key={contest.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white px-5 py-4 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-base font-semibold text-zinc-900 dark:text-white">
                      {contest.title}
                    </p>
                    <Badge tone={lifecycleTone[lifecycle]}>
                      {lifecycle === 'draft'
                        ? 'Draft'
                        : lifecycle === 'cancelled'
                          ? 'Cancelled'
                          : 'Published'}
                    </Badge>
                    <Badge tone={statusTone[displayStatus]}>
                      {displayStatus === 'running'
                        ? 'Live now'
                        : displayStatus === 'upcoming'
                          ? 'Upcoming'
                          : 'Ended'}
                    </Badge>
                    {contest.visibility === 'private' && (
                      <Badge tone="blue">Private</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                    {formatDhaka(contest.startAt)} → {formatDhaka(contest.endAt)} ·{' '}
                    {contest.durationMinutes} min · {contest.contestProblems.length}{' '}
                    problem{contest.contestProblems.length === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="flex gap-2">
                  <ButtonLink to={`/admin/contests/${contest.id}`} variant="outline" size="sm">
                    Manage
                  </ButtonLink>
                  <ButtonLink to={`/contests/${contest.id}`} variant="secondary" size="sm">
                    View page →
                  </ButtonLink>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
