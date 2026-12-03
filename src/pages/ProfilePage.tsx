import { doc, updateDoc } from 'firebase/firestore'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Badge } from '../components/Badge'
import { Button } from '../components/Button'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner, StatCard } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { db } from '../lib/firebase'
import { computeDisplayStatus } from '../lib/contests'
import { SUBMISSION_STATUS_LABEL } from '../lib/judge'
import {
  fetchContestById,
  fetchContestStandings,
  fetchUserContestParticipations,
  fetchUserStats,
  fetchUserSubmissions,
} from '../lib/queries'
import { formatDhaka } from '../lib/time'
import type {
  Contest,
  ContestParticipant,
  Submission,
} from '../lib/types'

const statusLabel = SUBMISSION_STATUS_LABEL

interface ContestHistoryEntry {
  participation: ContestParticipant
  contest: Contest | null
  rank: number | null
  solved: number
  penaltyMinutes: number
  points: number
}

export function ProfilePage() {
  const { user, profile, loading: authLoading, refreshProfile } = useAuth()
  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState({ totalSubmissions: 0, problemsSolved: 0, acceptanceRate: 0 })
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [contestHistory, setContestHistory] = useState<ContestHistoryEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)

  useEffect(() => {
    if (!profile) return
    setDisplayName(profile.displayName)
    setBio(profile.bio ?? '')
  }, [profile])

  useEffect(() => {
    if (!user) return
    let cancelled = false
    Promise.all([fetchUserStats(user.uid), fetchUserSubmissions(user.uid, 20)])
      .then(([userStats, userSubmissions]) => {
        if (cancelled) return
        setStats(userStats)
        setSubmissions(userSubmissions)
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [user])

  // Contest participation history (Prompt 5 §6): every contest joined,
  // with the rank, solved count and penalty from the server-computed
  // standings document for that contest.
  useEffect(() => {
    if (!user) return
    let cancelled = false
    fetchUserContestParticipations(user.uid)
      .then(async (participations) => {
        const entries = await Promise.all(
          participations.map(async (participation) => {
            const contest = await fetchContestById(participation.contestId).catch(() => null)
            const standings = await fetchContestStandings(participation.contestId).catch(
              () => null,
            )
            const row = standings?.rows.find((r) => r.userId === user.uid) ?? null
            const rank =
              standings && row
                ? standings.rows.findIndex((r) => r.userId === user.uid) + 1
                : null
            return {
              participation,
              contest,
              rank,
              solved: row?.solvedCount ?? 0,
              penaltyMinutes: row?.penaltyMinutes ?? 0,
              points: row?.points ?? 0,
            } as ContestHistoryEntry
          }),
        )
        if (!cancelled) setContestHistory(entries)
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setHistoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [user])

  const handleSave = async (event: FormEvent) => {
    event.preventDefault()
    if (!user) return
    const nextName = displayName.trim()
    const nextBio = bio.trim()
    if (nextName.length < 1 || nextName.length > 120) {
      setSaveError('Display name must be between 1 and 120 characters.')
      return
    }
    if (nextBio.length > 1000) {
      setSaveError('Bio must be 1000 characters or fewer.')
      return
    }
    setSaveError(null)
    setSavedMessage(null)
    setSaving(true)
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName: nextName,
        bio: nextBio,
      })
      await refreshProfile()
      setSavedMessage('Profile updated.')
    } catch {
      setSaveError('Could not save your profile. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  if (authLoading || !user) {
    return (
      <PageContainer>
        <Spinner label="Loading your profile…" />
      </PageContainer>
    )
  }

  if (!profile) {
    return (
      <PageContainer>
        <EmptyState
          title="Could not load your profile"
          description="Your user profile record could not be retrieved yet. Try reloading your profile."
          action={<Button onClick={() => void refreshProfile()}>Retry</Button>}
        />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <div className="flex items-center gap-4">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-900 text-2xl font-semibold text-white dark:bg-white dark:text-zinc-900">
          {profile.displayName.charAt(0).toUpperCase()}
        </span>
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
            {profile.displayName}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
            {profile.email} · <Badge tone={profile.role === 'admin' ? 'blue' : 'zinc'}>{profile.role}</Badge>
            {profile.isDemo && <Badge tone="amber">Demo account</Badge>}
          </p>
        </div>
      </div>

      {loading ? (
        <Spinner label="Loading your stats…" />
      ) : (
        <div className="mt-8 grid gap-4 sm:grid-cols-3">
          <StatCard label="Problems solved" value={String(stats.problemsSolved)} />
          <StatCard label="Total submissions" value={String(stats.totalSubmissions)} />
          <StatCard label="Acceptance rate" value={`${stats.acceptanceRate}%`} />
        </div>
      )}

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Contest history</h2>
        {historyLoading ? (
          <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">Loading your contests…</p>
        ) : contestHistory.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
            You have not joined any contests yet.{' '}
            <Link to="/contests" className="font-medium underline underline-offset-4">
              Browse contests →
            </Link>
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
            {contestHistory.map((entry) => {
              const contest = entry.contest
              const status = contest ? computeDisplayStatus(contest) : null
              return (
                <li key={entry.participation.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    {contest ? (
                      <Link
                        to={`/contests/${contest.id}`}
                        className="block truncate text-sm font-medium text-zinc-900 hover:underline dark:text-white"
                      >
                        {contest.title}
                      </Link>
                    ) : (
                      <span className="block truncate text-sm font-medium text-zinc-500 dark:text-zinc-400">
                        Contest unavailable
                      </span>
                    )}
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Joined{' '}
                      {entry.participation.joinedAt
                        ? formatDhaka(entry.participation.joinedAt)
                        : '—'}
                      {status ? ` · ${status === 'running' ? 'Live now' : status === 'upcoming' ? 'Upcoming' : 'Ended'}` : ''}
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-3 text-sm">
                    <span className="text-zinc-600 dark:text-zinc-300">
                      {entry.rank !== null ? `#${entry.rank}` : '—'}
                    </span>
                    <span className="text-zinc-600 dark:text-zinc-300">
                      {entry.solved} solved
                    </span>
                    <span className="text-zinc-600 dark:text-zinc-300">
                      {contest?.scoring?.type === 'points'
                        ? `${entry.points} pts`
                        : `${entry.penaltyMinutes}m penalty`}
                    </span>
                    {contest && (status === 'running' || status === 'ended') && (
                      <Link
                        to={`/contests/${contest.id}/workspace`}
                        className="font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
                      >
                        Workspace →
                      </Link>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <div className="mt-10 grid gap-10 lg:grid-cols-2">
        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Edit profile</h2>
          <form onSubmit={handleSave} className="mt-4 space-y-4">
            <div>
              <label htmlFor="displayName" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Display name
              </label>
              <input
                id="displayName"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
              />
            </div>
            <div>
              <label htmlFor="bio" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Bio
              </label>
              <textarea
                id="bio"
                rows={3}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="A little about you…"
                className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
              />
            </div>
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Email
              </label>
              <input
                id="email"
                type="email"
                value={profile.email}
                disabled
                className="mt-1 w-full cursor-not-allowed rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-800 dark:text-zinc-400"
              />
              <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
                Email addresses cannot be changed from here.
              </p>
            </div>
            {savedMessage && (
              <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                {savedMessage}
              </p>
            )}
            {saveError && (
              <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                {saveError}
              </p>
            )}
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save changes'}
            </Button>
          </form>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Submission history</h2>
          {submissions.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="No submissions yet"
                description="Once you submit solutions, your full history will appear here."
              />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
              {submissions.map((submission) => (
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
                      {submission.createdAt?.toDate().toLocaleString() ?? '—'}
                    </p>
                  </div>
                  <span className="shrink-0 text-sm font-medium text-zinc-600 dark:text-zinc-300">
                    {statusLabel[submission.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </PageContainer>
  )
}
