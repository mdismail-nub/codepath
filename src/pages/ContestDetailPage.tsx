import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { ConfigNotice } from '../components/ConfigNotice'
import { PageContainer } from '../components/Layout'
import { StandingsTable } from '../components/StandingsTable'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { useServerNow } from '../lib/clock'
import { db, isFirebaseConfigured } from '../lib/firebase'
import {
  computeDisplayStatus,
  contestInviteUrl,
  copyText,
  countUniqueParticipants,
  getLifecycle,
  isContestRunning,
  isPubliclyVisible,
  isSafeHttpUrl,
} from '../lib/contests'
import {
  fetchContestById,
  fetchContestParticipants,
  fetchContestParticipationDoc,
  fetchProblemById,
  fetchUserSubmissions,
  subscribeContestStandings,
} from '../lib/queries'
import {
  compareStandingRows,
  computeStandings,
  scoringConfigFor,
} from '../lib/scoring'
import { exportStandingsPdf, exportStandingsPng } from '../lib/standingsExport'
import { formatCountdown, formatDhaka } from '../lib/time'
import type {
  Contest,
  ContestParticipant,
  ContestStandings,
  Problem,
  StandingRow,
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
 * - Private contests hide problems, participants, and standings until the
 *   signed-in user completes server-side verification via POST /api/contests/join.
 * - Direct client joins are restricted by Firestore rules to open public
 *   contests without passwords or access codes.
 * - Live standings come from the server-computed `contestStandings`
 *   document (rewritten by the judge function after every judged contest
 *   submission), with PDF and PNG export support.
 * - The countdown uses the server-adjusted clock (src/lib/clock.ts).
 */
export function ContestDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile, loading: authLoading } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [contest, setContest] = useState<Contest | null>(null)
  const [participants, setParticipants] = useState<ContestParticipant[]>([])
  const [problems, setProblems] = useState<Map<string, Problem | null>>(new Map())
  const [standings, setStandings] = useState<ContestStandings | null>(null)
  const [ownSubmissions, setOwnSubmissions] = useState<Submission[]>([])
  const [loading, setLoading] = useState(isFirebaseConfigured)
  const [denied, setDenied] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [joined, setJoined] = useState(false)
  const [codeInput, setCodeInput] = useState('')
  const [passwordInput, setPasswordInput] = useState('')
  const [reloadNonce, setReloadNonce] = useState(0)
  // Server-adjusted clock for the countdown (src/lib/clock.ts) — the
  // countdown must not trust the participant's local clock alone.
  const { nowMs } = useServerNow()
  const [copied, setCopied] = useState(false)

  const isAdmin = profile?.role === 'admin'

  // Capture any ?code= invite parameter into in-memory state and strip it
  // from the URL bar immediately so access codes do not remain in history.
  useEffect(() => {
    const codeParam = searchParams.get('code')
    if (codeParam) {
      setCodeInput(codeParam)
      setSearchParams({}, { replace: true })
    }
  }, [searchParams, setSearchParams])

  useEffect(() => {
    if (!id || !isFirebaseConfigured) {
      setLoading(false)
      return
    }
    if (authLoading) return
    const contestId = id
    let cancelled = false
    setLoading(true)
    setDenied(false)
    setNotFound(false)
    async function load() {
      try {
        const loaded = await fetchContestById(contestId)
        if (!loaded) {
          if (!cancelled) setNotFound(true)
          return
        }
        if (cancelled) return
        setContest(loaded)
        const [ownParticipation, ownSubs] = await Promise.all([
          user
            ? fetchContestParticipationDoc(contestId, user.uid).catch(() => null)
            : Promise.resolve(null),
          user
            ? fetchUserSubmissions(user.uid, 200).catch(() => [] as Submission[])
            : Promise.resolve([] as Submission[]),
        ])
        if (cancelled) return

        const isUnlockedView =
          isAdmin || isPubliclyVisible(loaded) || Boolean(ownParticipation)

        const participantList = isUnlockedView
          ? await fetchContestParticipants(contestId).catch(() => [] as ContestParticipant[])
          : []
        if (cancelled) return
        const mergedParticipants =
          ownParticipation && !participantList.some((p) => p.userId === ownParticipation.userId)
            ? [...participantList, ownParticipation]
            : participantList
        setParticipants(mergedParticipants)
        setOwnSubmissions(ownSubs)
        if (user) {
          setJoined(Boolean(ownParticipation) || mergedParticipants.some((p) => p.userId === user.uid))
        } else {
          setJoined(false)
        }

        // Problem titles stay unloaded while a private contest is locked.
        const problemMap = new Map<string, Problem | null>()
        if (isUnlockedView) {
          await Promise.all(
            loaded.contestProblems.map(async (entry) => {
              try {
                problemMap.set(entry.problemId, await fetchProblemById(entry.problemId))
              } catch {
                problemMap.set(entry.problemId, null)
              }
            }),
          )
        }
        if (cancelled) return
        setProblems(problemMap)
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
  }, [id, user, authLoading, isAdmin, reloadNonce])

  // Live standings document — only subscribed when public, joined, or admin.
  useEffect(() => {
    if (!id || !contest) return
    if (!isPubliclyVisible(contest) && !joined && !isAdmin) return
    return subscribeContestStandings(
      id,
      (standingsDoc) => setStandings(standingsDoc),
      () => setStandings(null),
    )
  }, [id, contest, joined, isAdmin])

  const displayStatus = contest ? computeDisplayStatus(contest, nowMs) : 'upcoming'

  const standingsRows: StandingRow[] = useMemo(() => {
    if (!contest) return []
    const config = scoringConfigFor(contest)
    const startMs = contest.startAt?.toMillis() ?? 0
    const endMs = contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY
    const participantList = participants.map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
    }))
    if (!standings) {
      return computeStandings({
        problems: contest.contestProblems,
        participants: participantList,
        submissions: ownSubmissions.map((s) => ({
          userId: s.userId,
          problemId: s.problemId,
          status: s.status,
          createdAtMs: s.createdAt?.toMillis() ?? 0,
        })),
        startMs,
        endMs,
        config,
      })
    }
    const seen = new Set(standings.rows.map((r) => r.userId))
    const missing = participantList
      .filter((p) => !seen.has(p.userId))
      .map((p) => {
        const cells: StandingRow['problems'] = {}
        for (const entry of contest.contestProblems) {
          cells[entry.problemId] = {
            letter: entry.letter,
            status: 'unattempted',
            attempts: 0,
            wrongBeforeAc: 0,
            acMinutes: null,
          }
        }
        return {
          userId: p.userId,
          displayName: p.displayName,
          solvedCount: 0,
          penaltyMinutes: 0,
          points: 0,
          lastAcceptedAt: null,
          problems: cells,
        } as StandingRow
      })
    return [...standings.rows, ...missing].sort((a, b) =>
      compareStandingRows(a, b, config),
    )
  }, [contest, standings, participants, ownSubmissions])

  const requiresAccessCode = Boolean(contest?.requiresAccessCode || contest?.accessCodeHash)
  const requiresPassword = Boolean(contest?.requiresPassword || contest?.passwordHash)
  const requiresCredential = Boolean(
    contest && (contest.visibility === 'private' || requiresAccessCode || requiresPassword),
  )

  const handleJoin = async () => {
    if (!user || !contest) return
    if (
      contest.registrationDeadline &&
      nowMs > contest.registrationDeadline.toMillis()
    ) {
      setJoinError('Registration for this contest has closed.')
      return
    }
    if (computeDisplayStatus(contest, nowMs) === 'ended') {
      setJoinError('This contest has ended.')
      return
    }
    if (requiresAccessCode && !requiresPassword && !codeInput.trim()) {
      setJoinError('Enter the contest access code to join.')
      return
    }
    if (requiresPassword && !requiresAccessCode && !passwordInput) {
      setJoinError('Enter the contest password to join.')
      return
    }
    if (requiresAccessCode && requiresPassword && !codeInput.trim() && !passwordInput) {
      setJoinError('Enter either the access code or the contest password to join.')
      return
    }

    setJoinError(null)
    setJoining(true)
    try {
      const idToken = await user.getIdToken()
      const response = await fetch('/api/contests/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contestId: contest.id,
          accessCode: codeInput.trim(),
          password: passwordInput,
          idToken,
        }),
      })
      const payload = (await response.json().catch(() => ({}))) as {
        joined?: boolean
        displayName?: string
        error?: string
      }

      if (response.ok && payload.joined) {
        setPasswordInput('')
        setCodeInput('')
        setJoined(true)
        setReloadNonce((n) => n + 1)
        return
      }

      // Open public contests (no credential required) can fall back to the
      // Firestore-rules-permitted direct participant doc if the local server
      // does not have service credentials configured. Private/protected
      // contests strictly require server-side verification and never fall back.
      if (response.status === 503 && !requiresCredential) {
        const displayName = (
          profile?.displayName ||
          user.displayName ||
          user.email?.split('@')[0] ||
          'Coder'
        )
          .trim()
          .slice(0, 120)
        const participantRef = doc(db, 'contestParticipants', `${contest.id}_${user.uid}`)
        const existing = await getDoc(participantRef)
        if (existing.exists()) {
          setJoined(true)
          setReloadNonce((n) => n + 1)
          return
        }
        await setDoc(participantRef, {
          contestId: contest.id,
          userId: user.uid,
          displayName,
          joinedAt: serverTimestamp(),
        })
        setJoined(true)
        setReloadNonce((n) => n + 1)
        return
      }

      setJoinError(payload.error || 'Could not join this contest. Please try again.')
    } catch {
      setJoinError('Could not reach the contest registration service. Please try again.')
    } finally {
      setJoining(false)
    }
  }

  const handleCopyLink = async () => {
    if (!contest) return
    const url = contestInviteUrl(window.location.origin, contest.id)
    if (await copyText(url)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    }
  }

  const standingsStatusLabel =
    displayStatus === 'ended'
      ? 'Final standings'
      : displayStatus === 'running'
        ? 'Live standings'
        : 'Upcoming'

  const handleExportPdf = () => {
    if (!contest) return
    setExportError(null)
    try {
      exportStandingsPdf({
        contest,
        rows: standingsRows,
        statusLabel: standingsStatusLabel,
      })
    } catch {
      setExportError('Could not generate the PDF standings file.')
    }
  }

  const handleExportPng = () => {
    if (!contest) return
    setExportError(null)
    try {
      exportStandingsPng({
        contest,
        rows: standingsRows,
        statusLabel: standingsStatusLabel,
      })
    } catch {
      setExportError('Could not generate the PNG standings image.')
    }
  }

  if (loading) {
    return (
      <PageContainer>
        <Spinner label="Loading contest…" />
      </PageContainer>
    )
  }

  if (!isFirebaseConfigured) {
    return (
      <PageContainer>
        <ConfigNotice />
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
              <ButtonLink to="/login" state={{ from: location.pathname }}>
                Log in
              </ButtonLink>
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

  // Private contests remain locked until the viewer has joined (server-verified)
  // or is an admin.
  if (contest.visibility === 'private' && !joined && !isAdmin) {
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
            <Badge tone={statusTone[displayStatus]}>
              {displayStatus === 'running'
                ? 'Live now'
                : displayStatus === 'upcoming'
                  ? 'Upcoming'
                  : 'Ended'}
            </Badge>
          </div>
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">{contest.description}</p>
          <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-300">
            {requiresAccessCode || requiresPassword
              ? 'This is a private contest. Sign in and enter the access code or contest password to verify your invitation and join.'
              : 'This is an invitation-only private contest. Join to view the problems and standings.'}
          </p>

          {!user ? (
            <div className="mt-5 space-y-3">
              <div className="flex flex-wrap gap-2">
                <ButtonLink to="/login" state={{ from: `/contests/${contest.id}` }}>
                  Log in to join
                </ButtonLink>
                <ButtonLink to="/register" variant="outline" state={{ from: `/contests/${contest.id}` }}>
                  Create account
                </ButtonLink>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Private contest credentials are verified on the server after you sign in.
              </p>
            </div>
          ) : displayStatus === 'ended' ? (
            <p className="mt-5 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              This contest has ended and registration is closed.
            </p>
          ) : deadlinePassed ? (
            <p className="mt-5 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              The registration deadline for this contest has passed.
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              {requiresAccessCode && (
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
              {requiresPassword && (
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
              {joinError && (
                <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                  {joinError}
                </p>
              )}
              <Button onClick={() => void handleJoin()} disabled={joining}>
                {joining
                  ? 'Verifying & joining…'
                  : requiresAccessCode || requiresPassword
                    ? 'Verify & join contest'
                    : 'Join contest'}
              </Button>
            </div>
          )}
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

      {isSafeHttpUrl(contest.bannerUrl) && (
        <img
          src={contest.bannerUrl!.trim()}
          alt={`${contest.title} banner`}
          className="mt-4 max-h-64 w-full rounded-xl border border-zinc-200 object-cover dark:border-zinc-800"
          onError={(e) => {
            ;(e.target as HTMLImageElement).style.display = 'none'
          }}
        />
      )}

      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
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
        <div className="flex flex-col items-start gap-2 sm:items-end">
          {user ? (
            joined ? (
              <>
                <span className="rounded-lg bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                  ✓ You are registered
                </span>
                {(displayStatus === 'running' || displayStatus === 'ended') && (
                  <ButtonLink to={`/contests/${contest.id}/workspace`}>
                    Enter workspace →
                  </ButtonLink>
                )}
              </>
            ) : displayStatus === 'ended' ? (
              <Button disabled>Contest ended</Button>
            ) : deadlinePassed ? (
              <Button disabled>Registration closed</Button>
            ) : (
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
                {(requiresPassword || requiresAccessCode) && (
                  <div className="flex flex-wrap gap-2">
                    {requiresAccessCode && (
                      <input
                        value={codeInput}
                        onChange={(e) => setCodeInput(e.target.value)}
                        placeholder="Access code"
                        aria-label="Contest access code"
                        autoComplete="off"
                        className="w-40 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    )}
                    {requiresPassword && (
                      <input
                        type="password"
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        placeholder="Contest password"
                        aria-label="Contest password"
                        autoComplete="off"
                        className="w-44 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-white"
                      />
                    )}
                  </div>
                )}
                <Button onClick={() => void handleJoin()} disabled={joining}>
                  {joining ? 'Joining…' : 'Join contest'}
                </Button>
              </div>
            )
          ) : (
            <Button onClick={() => navigate('/login', { state: { from: `/contests/${contest.id}` } })}>
              Log in to join
            </Button>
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
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {joinError}
        </p>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-5">
        <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900 lg:col-span-3">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Details</h2>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Starts</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{formatDhaka(contest.startAt)}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Ends</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{formatDhaka(contest.endAt)}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Duration</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{contest.durationMinutes} minutes</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Registration deadline</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">
                {contest.registrationDeadline
                  ? formatDhaka(contest.registrationDeadline)
                  : 'None — open until the contest ends'}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Participants</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{countUniqueParticipants(participants)}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Problems</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{contest.contestProblems.length}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-zinc-500 dark:text-zinc-400">Scoring</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">
                {contest.scoring?.type === 'points' ? 'Points' : 'ICPC (solved, then penalty)'}
              </dd>
            </div>
          </dl>

          <div className="mt-6">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Contest rules
            </h3>
            <div className="mt-2 whitespace-pre-wrap rounded-lg bg-zinc-50 px-4 py-3 text-sm leading-relaxed text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">
              {contest.rules?.trim()
                ? contest.rules
                : `• Solve the problems by writing code in the contest workspace and submitting it before the contest ends.
• Each problem is judged against hidden test cases; the first Accepted submission on a problem counts.
• ICPC scoring: rank by problems solved, then total penalty — the minutes from the contest start to your first Accepted on each solved problem, plus 20 minutes for each wrong submission before it. Unsolved problems add no penalty.
• Submissions are individual work. Do not share code or solutions during the contest.
• When the contest ends, submissions close and the final standings are published.`}
            </div>
          </div>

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
                            to={
                              joined && (running || displayStatus === 'ended')
                                ? `/contests/${contest.id}/workspace?problem=${problem.id}`
                                : `/problems/${problem.id}`
                            }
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              Standings {displayStatus === 'ended' ? '(final)' : '(live)'}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" onClick={handleExportPdf}>
                Download PDF
              </Button>
              <Button variant="outline" size="sm" onClick={handleExportPng}>
                Download PNG
              </Button>
            </div>
          </div>
          {exportError && (
            <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
              {exportError}
            </p>
          )}
          {!standings && (
            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
              No submissions have been judged yet — the table fills in live
              as submissions are judged.
            </p>
          )}
          <StandingsTable
            rows={standingsRows}
            problems={contest.contestProblems}
            scoring={contest.scoring}
            highlightUserId={user?.uid ?? null}
            emptyMessage="No participants yet. Standings will appear here once the contest starts and participants submit solutions."
          />
          {joined && (displayStatus === 'running' || displayStatus === 'ended') && (
            <div className="mt-4">
              <ButtonLink to={`/contests/${contest.id}/workspace`} size="sm">
                Open the workspace →
              </ButtonLink>
            </div>
          )}
        </section>
      </div>
    </PageContainer>
  )
}
