import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { LeaderboardTable } from '../components/LeaderboardTable'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { db } from '../lib/firebase'
import {
  computeDisplayStatus,
  computeLeaderboard,
  contestInviteUrl,
  copyText,
  countUniqueParticipants,
  getLifecycle,
  isContestRunning,
  verifyAccessCode,
  verifyContestPassword,
} from '../lib/contests'
import {
  fetchContestById,
  fetchContestParticipants,
  fetchContestSubmissions,
  fetchProblemById,
  fetchUserSubmissions,
} from '../lib/queries'
import { formatCountdown, formatDhaka } from '../lib/time'
import type {
  Contest,
  ContestParticipant,
  LeaderboardRow,
  Problem,
  Submission,
} from '../lib/types'

const statusTone = {
  upcoming: 'blue',
  running: 'green',
  ended: 'zinc',
} as const

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700'

/**
 * Participant contest page.
 *
 * - Private contests show a locked state until the correct access code or
 *   password is entered (hashes are compared client-side; see the
 *   limitation note in VERIFICATION.md — this gate is UI-level, not a
 *   server-side enforcement).
 * - Join is blocked after the registration deadline, after the contest
 *   ends, and for duplicate joins (participant documents use the
 *   deterministic id `{contestId}_{userId}`).
 * - Problems show their contest letter, points, and unlock time; problems
 *   are locked until the contest starts and until their availableAt.
 * - Live standings reuse the same leaderboard computation as the admin
 *   dashboard. Participants cannot read other participants' submissions
 *   (Firestore rules), so for non-admins the standings show the
 *   participant list plus the viewer's own points; admins see the full
 *   leaderboard.
 */
export function ContestDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [contest, setContest] = useState<Contest | null>(null)
  const [participants, setParticipants] = useState<ContestParticipant[]>([])
  const [problems, setProblems] = useState<Map<string, Problem | null>>(new Map())
  const [submissions, setSubmissions] = useState<Submission[]>([])
  const [standingsLimited, setStandingsLimited] = useState(false)
  const [ownSubmissions, setOwnSubmissions] = useState<Submission[]>([])
  const [loading, setLoading] = useState(true)
  const [denied, setDenied] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const [joined, setJoined] = useState(false)
  const [unlocked, setUnlocked] = useState(false)
  const [codeInput, setCodeInput] = useState('')
  const [passwordInput, setPasswordInput] = useState('')
  const [unlockError, setUnlockError] = useState<string | null>(null)
  const [unlocking, setUnlocking] = useState(false)
  const [unlockedCode, setUnlockedCode] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(Date.now())
  const [copied, setCopied] = useState(false)

  const isAdmin = profile?.role === 'admin'

  useEffect(() => {
    if (!id) return
    const contestId = id
    let cancelled = false
    async function load() {
      try {
        const loaded = await fetchContestById(contestId)
        if (!loaded) {
          if (!cancelled) setNotFound(true)
          return
        }
        if (cancelled) return
        setContest(loaded)
        const [participantList, ownSubs] = await Promise.all([
          fetchContestParticipants(contestId).catch(() => [] as ContestParticipant[]),
          user
            ? fetchUserSubmissions(user.uid, 200).catch(() => [] as Submission[])
            : Promise.resolve([] as Submission[]),
        ])
        if (cancelled) return
        setParticipants(participantList)
        setOwnSubmissions(ownSubs)
        if (user) setJoined(participantList.some((p) => p.userId === user.uid))

        // Problem titles (a draft problem is unreadable for participants).
        const problemMap = new Map<string, Problem | null>()
        await Promise.all(
          loaded.contestProblems.map(async (entry) => {
            try {
              problemMap.set(entry.problemId, await fetchProblemById(entry.problemId))
            } catch {
              problemMap.set(entry.problemId, null)
            }
          }),
        )
        if (cancelled) return
        setProblems(problemMap)

        // Contest submissions for the leaderboard. This is denied for
        // non-admins by the Firestore rules (submissions are readable
        // only by their owner or an admin) — that is expected, see the
        // standings note below.
        try {
          setSubmissions(await fetchContestSubmissions(loaded))
        } catch {
          if (!cancelled) setStandingsLimited(true)
        }
      } catch {
        if (!cancelled) setDenied(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [id, user])

  // Private-contest gate: admins bypass it; no code/password set means
  // link-only; otherwise the ?code= param, a remembered unlock, or the
  // form unlocks the page.
  useEffect(() => {
    if (!contest) return
    if (profile?.role === 'admin') {
      setUnlocked(true)
      return
    }
    if (contest.visibility !== 'private') {
      setUnlocked(true)
      return
    }
    if (!contest.accessCodeHash && !contest.passwordHash) {
      setUnlocked(true)
      return
    }
    if (window.sessionStorage.getItem(`codepath:unlocked:${contest.id}`) === '1') {
      setUnlocked(true)
      return
    }
    const codeParam = searchParams.get('code')
    if (codeParam && contest.accessCodeHash) {
      setCodeInput(codeParam)
      void (async () => {
        if (await verifyAccessCode(codeParam, contest.accessCodeHash as string)) {
          window.sessionStorage.setItem(`codepath:unlocked:${contest.id}`, '1')
          setUnlockedCode(codeParam)
          setUnlocked(true)
        } else {
          setUnlockError('That access code did not work for this contest.')
        }
      })()
    }
  }, [contest, searchParams, profile])

  // Countdown ticker while the contest is upcoming or running.
  const displayStatus = contest ? computeDisplayStatus(contest, nowMs) : 'upcoming'
  useEffect(() => {
    if (!contest || displayStatus === 'ended') return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [contest, displayStatus])

  const leaderboard: LeaderboardRow[] = useMemo(() => {
    if (!contest) return []
    return computeLeaderboard(
      contest.contestProblems,
      submissions.map((s) => ({
        userId: s.userId,
        problemId: s.problemId,
        status: s.status,
        createdAtMs: s.createdAt?.toMillis() ?? 0,
      })),
      participants.map((p) => ({ userId: p.userId, displayName: p.displayName })),
      contest.startAt?.toMillis() ?? 0,
      contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY,
    )
  }, [contest, submissions, participants])

  const ownPoints = useMemo(() => {
    if (!contest || !user) return { points: 0, solved: 0 }
    const pointsByProblem = new Map(contest.contestProblems.map((p) => [p.problemId, p.points]))
    const solved = new Set<string>()
    let points = 0
    const start = contest.startAt?.toMillis() ?? 0
    const end = contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY
    for (const submission of ownSubmissions) {
      if (submission.status !== 'accepted') continue
      if (!pointsByProblem.has(submission.problemId)) continue
      const created = submission.createdAt?.toMillis() ?? 0
      if (created < start || created > end) continue
      if (solved.has(submission.problemId)) continue
      solved.add(submission.problemId)
      points += pointsByProblem.get(submission.problemId) ?? 0
    }
    return { points, solved: solved.size }
  }, [contest, ownSubmissions, user])

  const handleUnlock = async () => {
    if (!contest) return
    setUnlockError(null)
    setUnlocking(true)
    try {
      const codeOk =
        contest.accessCodeHash && codeInput.trim()
          ? await verifyAccessCode(codeInput, contest.accessCodeHash)
          : false
      const passwordOk =
        contest.passwordHash && passwordInput
          ? await verifyContestPassword(passwordInput, contest.passwordHash)
          : false
      if (codeOk || passwordOk) {
        window.sessionStorage.setItem(`codepath:unlocked:${contest.id}`, '1')
        if (codeOk) setUnlockedCode(codeInput.trim())
        setUnlocked(true)
      } else {
        setUnlockError(
          contest.accessCodeHash && contest.passwordHash
            ? 'That access code or password did not work for this contest.'
            : contest.accessCodeHash
              ? 'That access code did not work for this contest.'
              : 'That password did not work for this contest.',
        )
      }
    } finally {
      setUnlocking(false)
    }
  }

  const handleJoin = async () => {
    if (!user || !contest || !profile) return
    if (
      contest.registrationDeadline &&
      Date.now() > contest.registrationDeadline.toMillis()
    ) {
      setJoinError('Registration for this contest has closed.')
      return
    }
    if (computeDisplayStatus(contest) === 'ended') {
      setJoinError('This contest has ended.')
      return
    }
    setJoinError(null)
    setJoining(true)
    try {
      const participantRef = doc(db, 'contestParticipants', `${contest.id}_${user.uid}`)
      const existing = await getDoc(participantRef)
      if (existing.exists()) {
        setJoined(true)
        return
      }
      // Participant documents deliberately store NO email address
      // (Prompt 4.1): emails live only in users/{uid}, so registration
      // lists can be readable for public contests without exposing
      // emails. Admin CSV export and participant search resolve the email
      // from the user profile instead.
      await setDoc(participantRef, {
        contestId: contest.id,
        userId: user.uid,
        displayName: profile.displayName,
        joinedAt: serverTimestamp(),
      })
      setJoined(true)
      setParticipants((prev) => [
        ...prev,
        {
          id: participantRef.id,
          contestId: contest.id,
          userId: user.uid,
          displayName: profile.displayName,
          email: user.email ?? profile.email ?? '',
          joinedAt: null,
        },
      ])
    } catch {
      setJoinError('Could not join this contest. Please try again.')
    } finally {
      setJoining(false)
    }
  }

  const handleCopyLink = async () => {
    if (!contest) return
    const url = contestInviteUrl(window.location.origin, contest.id, unlockedCode)
    if (await copyText(url)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    }
  }

  if (loading) {
    return (
      <PageContainer>
        <Spinner label="Loading contest…" />
      </PageContainer>
    )
  }

  if (denied) {
    return (
      <PageContainer>
        <EmptyState
          title="This contest isn't available to you"
          description="This contest may be private, still a draft, or removed. If you were invited, log in with the invited account or ask the organiser for the invitation link."
          action={
            user ? (
              <ButtonLink to="/contests">Back to contests</ButtonLink>
            ) : (
              <ButtonLink to="/login">Log in</ButtonLink>
            )
          }
        />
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

  const lifecycle = getLifecycle(contest)
  const running = isContestRunning(contest, nowMs)
  const deadlinePassed =
    contest.registrationDeadline !== null &&
    nowMs > contest.registrationDeadline.toMillis()
  const sortedProblems = [...contest.contestProblems].sort((a, b) => a.order - b.order)

  // Private contest, still locked.
  if (contest.visibility === 'private' && !unlocked) {
    return (
      <PageContainer>
        <Link
          to="/contests"
          className="text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
        >
          ← Back to contests
        </Link>
        <div className="mx-auto mt-8 max-w-xl rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-white">
              {contest.title}
            </h1>
            <Badge tone="blue">Private</Badge>
          </div>
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">{contest.description}</p>
          <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-300">
            This is a private contest. Enter the access code or the contest
            password to see the problems and join.
          </p>
          <div className="mt-4 space-y-4">
            {contest.accessCodeHash && (
              <div>
                <label htmlFor="cd-code" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Access code
                </label>
                <input
                  id="cd-code"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="e.g. K7M2QX9P"
                  autoComplete="off"
                  className={inputClass}
                />
              </div>
            )}
            {contest.passwordHash && (
              <div>
                <label htmlFor="cd-password" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Contest password
                </label>
                <input
                  id="cd-password"
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Contest password"
                  autoComplete="off"
                  className={inputClass}
                />
              </div>
            )}
            {unlockError && (
              <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                {unlockError}
              </p>
            )}
            <Button onClick={() => void handleUnlock()} disabled={unlocking}>
              {unlocking ? 'Checking…' : 'Unlock contest'}
            </Button>
            {!user && (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                You will still need to{' '}
                <Link to="/login" className="font-medium underline underline-offset-4">
                  log in
                </Link>{' '}
                to join once unlocked.
              </p>
            )}
          </div>
        </div>
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <Link
        to="/contests"
        className="text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
      >
        ← Back to contests
      </Link>

      {contest.bannerUrl && (
        <img
          src={contest.bannerUrl}
          alt={`${contest.title} banner`}
          className="mt-4 max-h-64 w-full rounded-xl border border-zinc-200 object-cover dark:border-zinc-800"
          onError={(e) => {
            ;(e.target as HTMLImageElement).style.display = 'none'
          }}
        />
      )}

      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
              {contest.title}
            </h1>
            <Badge tone={statusTone[displayStatus]}>
              {displayStatus === 'running'
                ? 'Live now'
                : displayStatus === 'upcoming'
                  ? 'Upcoming'
                  : 'Ended'}
            </Badge>
            {lifecycle === 'draft' && <Badge tone="amber">Draft</Badge>}
            {lifecycle === 'cancelled' && <Badge tone="red">Cancelled</Badge>}
            {contest.visibility === 'private' && <Badge tone="blue">Private</Badge>}
            {contest.isDemo && <DemoBadge />}
          </div>
          <p className="mt-2 max-w-2xl text-sm text-zinc-500 dark:text-zinc-400">
            {contest.description}
          </p>
          {displayStatus === 'upcoming' && contest.startAt && (
            <p className="mt-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Starts in {formatCountdown(contest.startAt.toMillis(), nowMs)}
            </p>
          )}
          {displayStatus === 'running' && contest.endAt && (
            <p className="mt-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Ends in {formatCountdown(contest.endAt.toMillis(), nowMs)}
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-2">
          {user ? (
            joined ? (
              <span className="rounded-lg bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                ✓ You are registered
              </span>
            ) : displayStatus === 'ended' ? (
              <Button disabled>Contest ended</Button>
            ) : deadlinePassed ? (
              <Button disabled>Registration closed</Button>
            ) : (
              <Button onClick={() => void handleJoin()} disabled={joining}>
                {joining ? 'Joining…' : 'Join contest'}
              </Button>
            )
          ) : (
            <Button onClick={() => navigate('/login')}>Log in to join</Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void handleCopyLink()}>
            {copied ? 'Link copied ✓' : 'Copy invitation link'}
          </Button>
        </div>
      </div>

      {isAdmin && (
        <p className="mt-4 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
          You are viewing this contest as an admin.{' '}
          <Link to={`/admin/contests/${contest.id}`} className="font-medium underline underline-offset-4">
            Open the contest dashboard →
          </Link>
        </p>
      )}
      {lifecycle === 'draft' && isAdmin && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-950 dark:text-amber-300">
          This contest is a draft — only admins can see it. Publish it from the contest dashboard.
        </p>
      )}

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
              <dd className="font-medium text-zinc-900 dark:text-white">{formatDhaka(contest.startAt)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Ends</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{formatDhaka(contest.endAt)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Duration</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{contest.durationMinutes} minutes</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Registration deadline</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">
                {contest.registrationDeadline
                  ? formatDhaka(contest.registrationDeadline)
                  : 'None — open until the contest ends'}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-zinc-500 dark:text-zinc-400">Participants</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{countUniqueParticipants(participants)}</dd>
            </div>
          </dl>

          <div className="mt-6">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Problems in this contest
            </h3>
            {sortedProblems.length === 0 ? (
              <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
                No problems have been added to this contest yet.
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {sortedProblems.map((entry) => {
                  const problem = problems.get(entry.problemId) ?? null
                  const unlockAt = entry.availableAt?.toMillis() ?? null
                  const lockedByTime =
                    !running && displayStatus !== 'ended' && !isAdmin
                  const lockedByUnlock =
                    unlockAt !== null && nowMs < unlockAt && !isAdmin
                  const locked = lockedByTime || lockedByUnlock
                  return (
                    <li
                      key={entry.problemId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-100 px-3 py-2.5 text-sm dark:border-zinc-800"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-zinc-900 text-xs font-bold text-white dark:bg-white dark:text-zinc-900">
                          {entry.letter}
                        </span>
                        {problem && !locked ? (
                          <Link
                            to={`/problems/${problem.id}`}
                            className="truncate font-medium text-zinc-900 hover:underline dark:text-white"
                          >
                            {problem.title}
                          </Link>
                        ) : (
                          <span className="truncate font-medium text-zinc-500 dark:text-zinc-400">
                            {problem?.title ?? 'Problem unavailable'}
                          </span>
                        )}
                        <span className="font-mono text-xs text-zinc-400 dark:text-zinc-500">
                          {problem?.problemCode ?? ''}
                        </span>
                      </span>
                      <span className="shrink-0 text-zinc-500 dark:text-zinc-400">
                        {entry.points} pts
                        {lockedByUnlock && unlockAt !== null
                          ? ` · unlocks ${formatDhaka(new Date(unlockAt))}`
                          : lockedByTime
                            ? ' · available when the contest starts'
                            : ''}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-2">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Standings</h2>
          {standingsLimited ? (
            <div>
              {user && joined && (
                <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                  Your score: {ownPoints.points} pts · {ownPoints.solved} problem
                  {ownPoints.solved === 1 ? '' : 's'} solved
                </p>
              )}
              {participants.length > 0 ? (
                <ul className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800">
                  {participants.map((participant, index) => (
                    <li
                      key={participant.id}
                      className="flex items-center justify-between py-2.5 text-sm"
                    >
                      <span className="text-zinc-500 dark:text-zinc-400">#{index + 1}</span>
                      <span className="flex-1 px-3 font-medium text-zinc-900 dark:text-white">
                        {participant.displayName}
                        {user && participant.userId === user.uid && (
                          <span className="ml-2 text-xs font-normal text-emerald-700 dark:text-emerald-300">
                            (you)
                          </span>
                        )}
                      </span>
                      <span className="text-zinc-500 dark:text-zinc-400">
                        {user && participant.userId === user.uid
                          ? `${ownPoints.points} pts`
                          : '— pts'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
                  No participants yet. Standings will appear here once the contest
                  starts and participants submit solutions.
                </p>
              )}
              <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500">
                The full live leaderboard is computed from contest submissions,
                which only admins can read — participants see their own score
                here. Scoring: points for each distinct problem solved (first
                Accepted counts); ties break by whoever finished their last
                solved problem first.
              </p>
            </div>
          ) : (
            <LeaderboardTable
              rows={leaderboard}
              highlightUserId={user?.uid ?? null}
              emptyMessage="No participants yet. Standings will appear here once the contest starts and participants submit solutions."
            />
          )}
        </section>
      </div>
    </PageContainer>
  )
}
