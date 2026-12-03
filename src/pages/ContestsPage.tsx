import { useEffect, useState } from 'react'
import { ContestCard } from '../components/Cards'
import { ConfigNotice } from '../components/ConfigNotice'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { computeDisplayStatus } from '../lib/contests'
import { isFirebaseConfigured } from '../lib/firebase'
import { fetchContestParticipantCounts, fetchPublicContests } from '../lib/queries'
import { formatDhaka } from '../lib/time'
import type { Contest } from '../lib/types'

type Filter = 'all' | 'upcoming' | 'running' | 'ended'

export function ContestsPage() {
  const [contests, setContests] = useState<Contest[]>([])
  const [participantCounts, setParticipantCounts] = useState<Map<string, number>>(
    new Map(),
  )
  const [loading, setLoading] = useState(isFirebaseConfigured)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')

  useEffect(() => {
    if (!isFirebaseConfigured) {
      setLoading(false)
      return
    }
    let cancelled = false
    // Public list only: drafts and private contests never appear here.
    fetchPublicContests()
      .then((data) => {
        if (!cancelled) setContests(data)
      })
      .catch(() => {
        if (!cancelled) setError('Could not load contests. Check your Firebase setup and try again.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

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

  const filtered =
    filter === 'all' ? contests : contests.filter((c) => computeDisplayStatus(c) === filter)

  return (
    <PageContainer>
      <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">Contests</h1>
      <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        Timed contests to test your skills. Contests marked “Demo data” are seeded demonstration
        content.
      </p>

      <div className="mt-6">
        <ConfigNotice />
      </div>

      <div className="mt-6 flex flex-wrap gap-2" role="group" aria-label="Filter contests by status">
        {(
          [
            ['all', 'All'],
            ['upcoming', 'Upcoming'],
            ['running', 'Live now'],
            ['ended', 'Ended'],
          ] as [Filter, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            aria-pressed={filter === value}
            className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
              filter === value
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

      {loading ? (
        <Spinner label="Loading contests…" />
      ) : filtered.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No contests here yet"
            description="There are no contests in this category. Try another filter, or check back later."
          />
        </div>
      ) : (
        <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((contest) => (
            <ContestCard
              key={contest.id}
              contest={contest}
              participantCount={participantCounts.get(contest.id) ?? null}
            />
          ))}
        </div>
      )}

      <p className="mt-8 text-xs text-zinc-400 dark:text-zinc-500">
        All times shown in Asia/Dhaka. {filtered.length > 0 && `Next contest starts ${formatDhaka(filtered[0].startAt)}.`}
      </p>
    </PageContainer>
  )
}
