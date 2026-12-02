import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
} from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { formatDate } from '../components/Cards'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { db } from '../lib/firebase'
import type { Contest, ContestParticipant } from '../lib/types'

const statusTone = {
  upcoming: 'blue',
  running: 'green',
  ended: 'zinc',
} as const

export function ContestDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile } = useAuth()
  const navigate = useNavigate()
  const [contest, setContest] = useState<Contest | null>(null)
  const [participants, setParticipants] = useState<ContestParticipant[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const [joined, setJoined] = useState(false)

  useEffect(() => {
    if (!id) return
    const contestId = id
    let cancelled = false
    async function load() {
      try {
        const snapshot = await getDoc(doc(db, 'contests', contestId))
        if (!snapshot.exists()) {
          if (!cancelled) setNotFound(true)
          return
        }
        if (cancelled) return
        setContest({ id: snapshot.id, ...snapshot.data() } as Contest)
        const participantSnapshot = await getDocs(
          query(collection(db, 'contestParticipants'), where('contestId', '==', contestId)),
        )
        if (cancelled) return
        const list = participantSnapshot.docs.map(
          (d) => ({ id: d.id, ...d.data() }) as ContestParticipant,
        )
        setParticipants(list)
        if (user) setJoined(list.some((p) => p.userId === user.uid))
      } catch {
        if (!cancelled) setNotFound(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [id, user])

  const handleJoin = async () => {
    if (!user || !contest || !profile) return
    setJoinError(null)
    setJoining(true)
    try {
      await addDoc(collection(db, 'contestParticipants'), {
        contestId: contest.id,
        userId: user.uid,
        displayName: profile.displayName,
        joinedAt: serverTimestamp(),
      })
      setJoined(true)
      setParticipants((prev) => [
        ...prev,
        {
          id: `local-${user.uid}`,
          contestId: contest.id,
          userId: user.uid,
          displayName: profile.displayName,
          joinedAt: null,
        },
      ])
    } catch {
      setJoinError('Could not join this contest. Please try again.')
    } finally {
      setJoining(false)
    }
  }

  if (loading) {
    return (
      <PageContainer>
        <Spinner label="Loading contest…" />
      </PageContainer>
    )
  }

  if (notFound || !contest) {
    return (
      <PageContainer>
        <EmptyState
          title="Contest not found"
          description="This contest may have been removed, or the link is incorrect."
          action={<ButtonLink to="/contests">Back to contests</ButtonLink>}
        />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <Link to="/contests" className="text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white">
        ← Back to contests
      </Link>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
              {contest.title}
            </h1>
            <Badge tone={statusTone[contest.status]}>
              {contest.status === 'running'
                ? 'Live now'
                : contest.status === 'upcoming'
                  ? 'Upcoming'
                  : 'Ended'}
            </Badge>
            {contest.isDemo && <DemoBadge />}
          </div>
          <p className="mt-2 max-w-2xl text-sm text-zinc-500 dark:text-zinc-400">
            {contest.description}
          </p>
        </div>
        {user ? (
          joined ? (
            <span className="rounded-lg bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
              ✓ You are registered
            </span>
          ) : contest.status === 'ended' ? (
            <Button disabled>Contest ended</Button>
          ) : (
            <Button onClick={handleJoin} disabled={joining}>
              {joining ? 'Joining…' : 'Join contest'}
            </Button>
          )
        ) : (
          <Button onClick={() => navigate('/login')}>Log in to join</Button>
        )}
      </div>

      {joinError && (
        <p className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {joinError}
        </p>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-5">
        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-3">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Details</h2>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Starts</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{formatDate(contest.startAt)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Ends</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{formatDate(contest.endAt)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Duration</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{contest.durationMinutes} minutes</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Problems</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{contest.problemIds.length}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Participants</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{participants.length}</dd>
            </div>
          </dl>
          {contest.problemIds.length > 0 && (
            <div className="mt-6">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">Problems in this contest</h3>
              <ul className="mt-2 space-y-1">
                {contest.problemIds.map((problemId) => (
                  <li key={problemId}>
                    <Link
                      to={`/problems/${problemId}`}
                      className="text-sm text-zinc-600 underline-offset-4 hover:underline dark:text-zinc-300"
                    >
                      View problem →
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-2">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Standings</h2>
          {contest.status === 'ended' || participants.length > 0 ? (
            <ul className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800">
              {participants.map((participant, index) => (
                <li key={participant.id} className="flex items-center justify-between py-2.5 text-sm">
                  <span className="text-zinc-500 dark:text-zinc-400">#{index + 1}</span>
                  <span className="flex-1 px-3 font-medium text-zinc-900 dark:text-white">
                    {participant.displayName}
                  </span>
                  <span className="text-zinc-500 dark:text-zinc-400">— pts</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
              No participants yet. Standings will appear here once the contest starts and
              participants submit solutions.
            </p>
          )}
          <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500">
            Full scoring and live standings arrive with the contest engine in a later phase.
          </p>
        </section>
      </div>
    </PageContainer>
  )
}
