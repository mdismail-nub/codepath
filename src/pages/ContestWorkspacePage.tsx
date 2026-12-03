import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Badge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { ContestEditor } from '../components/ContestEditor'
import { ProblemStatement } from '../components/ProblemStatement'
import { StandingsTable } from '../components/StandingsTable'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { useServerNow } from '../lib/clock'
import {
  computeDisplayStatus,
  getLifecycle,
  isPubliclyVisible,
} from '../lib/contests'
import { SUBMISSION_STATUS_LABEL } from '../lib/judge'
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
  problemAttemptStatus,
  scoringConfigFor,
  type ProblemAttemptStatus,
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

type Tab = 'problems' | 'standings' | 'submissions'

const statusBadge: Record<ProblemAttemptStatus, { label: string; tone: 'green' | 'amber' | 'zinc' }> = {
  accepted: { label: 'Accepted', tone: 'green' },
  attempted: { label: 'Attempted', tone: 'amber' },
  'not-attempted': { label: 'Not attempted', tone: 'zinc' },
}

const statusTone = {
  upcoming: 'blue',
  running: 'green',
  ended: 'zinc',
} as const

/**
 * Contest workspace — the participant's distraction-free contest
 * interface (Prompt 5).
 *
 * - Left sidebar: problem list (A, B, C, …) with per-problem status
 *   (not attempted / attempted / accepted) from the participant's own
 *   submissions inside the contest window. On small screens it becomes
 *   a horizontal chip row above the problem.
 * - Main section: the selected problem's statement (description,
 *   input/output format, constraints, samples) and the code editor
 *   (language, Run samples, Submit).
 * - Top bar: contest name, server-based countdown, tabs (Problems /
 *   Standings / My submissions), Exit back to the contest overview.
 * - Standings: the server-computed standings document, subscribed live
 *   — it moves when other participants' submissions are judged, with no
 *   reload. Participants who joined after the last recompute are merged
 *   in as zero rows so the table is never missing a name.
 * - When the contest ends, submitting stops (the button disables and
 *   the judge function + Firestore rules enforce the same window
 *   server-side), history is preserved, and the final standings stay
 *   visible. Before the contest starts, problems stay locked, matching
 *   the overview page.
 *
 * Access: signed-in, registered participants (or admins, view-only).
 * Anyone else is sent to the contest overview to join first.
 */
export function ContestWorkspacePage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const { nowMs, clockSynced } = useServerNow()

  const [contest, setContest] = useState<Contest | null>(null)
  const [participants, setParticipants] = useState<ContestParticipant[]>([])
  const [problems, setProblems] = useState<Map<string, Problem | null>>(new Map())
  const [ownSubmissions, setOwnSubmissions] = useState<Submission[]>([])
  const [standings, setStandings] = useState<ContestStandings | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [tab, setTab] = useState<Tab>('problems')
  const [refreshNonce, setRefreshNonce] = useState(0)

  const isAdmin = profile?.role === 'admin'

  useEffect(() => {
    if (!id || !user) return
    const contestId = id
    const uid = user.uid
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
        const [ownParticipation, ownSubs] = await Promise.all([
          fetchContestParticipationDoc(contestId, uid).catch(() => null),
          fetchUserSubmissions(uid, 200).catch(() => [] as Submission[]),
        ])
        if (cancelled) return
        const canListParticipants =
          isAdmin || isPubliclyVisible(loaded) || Boolean(ownParticipation)
        const participantList = canListParticipants
          ? await fetchContestParticipants(contestId).catch(() => [] as ContestParticipant[])
          : []
        if (cancelled) return
        const mergedParticipants =
          ownParticipation && !participantList.some((p) => p.userId === ownParticipation.userId)
            ? [...participantList, ownParticipation]
            : participantList
        setParticipants(mergedParticipants)
        setOwnSubmissions(ownSubs)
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
        if (!cancelled) setProblems(problemMap)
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
  }, [id, user, isAdmin])

  const displayStatus = contest ? computeDisplayStatus(contest, nowMs) : 'upcoming'
  const running = displayStatus === 'running'
  const ended = displayStatus === 'ended'

  const joined = useMemo(
    () => (user ? participants.some((p) => p.userId === user.uid) : false),
    [participants, user],
  )

  // Live standings document (recomputed server-side after every judged
  // contest submission).
  useEffect(() => {
    if (!id || !contest) return
    if (!isPubliclyVisible(contest) && !joined && !isAdmin) return
    return subscribeContestStandings(
      id,
      (doc) => setStandings(doc),
      () => setStandings(null),
    )
  }, [id, contest, joined, isAdmin])

  // Refresh the participant's own submissions after they submit.
  useEffect(() => {
    if (!user || refreshNonce === 0) return
    let cancelled = false
    fetchUserSubmissions(user.uid, 200)
      .then((subs) => {
        if (!cancelled) setOwnSubmissions(subs)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [user, refreshNonce])

  // (displayStatus, running, ended, joined computed above)

  const sortedEntries = useMemo(
    () =>
      contest ? [...contest.contestProblems].sort((a, b) => a.order - b.order) : [],
    [contest],
  )

  const selectedProblemId = useMemo(() => {
    const requested = searchParams.get('problem')
    if (requested && sortedEntries.some((e) => e.problemId === requested)) {
      return requested
    }
    return sortedEntries[0]?.problemId ?? null
  }, [searchParams, sortedEntries])

  const selectedEntry = sortedEntries.find((e) => e.problemId === selectedProblemId) ?? null
  const selectedProblem = selectedProblemId ? (problems.get(selectedProblemId) ?? null) : null

  const windowStartMs = contest?.startAt?.toMillis() ?? 0
  const windowEndMs = contest?.endAt?.toMillis() ?? Number.POSITIVE_INFINITY

  const ownContestSubmissions = useMemo(() => {
    const ids = new Set(sortedEntries.map((e) => e.problemId))
    return ownSubmissions
      .filter((s) => {
        if (!ids.has(s.problemId)) return false
        const created = s.createdAt?.toMillis() ?? 0
        return created >= windowStartMs && created <= windowEndMs
      })
      .sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0))
  }, [ownSubmissions, sortedEntries, windowStartMs, windowEndMs])

  const ownScoringSubmissions = useMemo(
    () =>
      ownContestSubmissions.map((s) => ({
        userId: s.userId,
        problemId: s.problemId,
        status: s.status,
        createdAtMs: s.createdAt?.toMillis() ?? 0,
      })),
    [ownContestSubmissions],
  )

  const selectProblem = (problemId: string) => {
    setSearchParams({ problem: problemId }, { replace: true })
    setTab('problems')
  }

  // Standings rows: the server document when present, with zero rows
  // merged in for participants who joined after its last recompute;
  // all-zero rows from the participant list before any submission.
  const standingsRows: StandingRow[] = useMemo(() => {
    if (!contest) return []
    const config = scoringConfigFor(contest)
    if (!standings) {
      return computeStandings({
        problems: contest.contestProblems,
        participants: participants.map((p) => ({ userId: p.userId, displayName: p.displayName })),
        submissions: [],
        startMs: windowStartMs,
        endMs: windowEndMs,
        config,
      })
    }
    const seen = new Set(standings.rows.map((r) => r.userId))
    const missing = participants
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
  }, [contest, standings, participants, windowStartMs, windowEndMs])

  const ownRow = useMemo(
    () => (user ? standingsRows.find((r) => r.userId === user.uid) ?? null : null),
    [standingsRows, user],
  )

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
        <Spinner label="Loading workspace…" />
      </div>
    )
  }

  if (notFound || !contest) {
    return (
      <div className="mx-auto w-full max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
        <EmptyState
          title="Contest not found"
          description="This contest may have been removed, or the link is incorrect."
          action={<ButtonLink to="/contests">Back to contests</ButtonLink>}
        />
      </div>
    )
  }

  const lifecycle = getLifecycle(contest)
  if ((lifecycle === 'draft' || lifecycle === 'cancelled') && !isAdmin) {
    return (
      <div className="mx-auto w-full max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
        <EmptyState
          title="This contest isn't available to you"
          description="This contest may be a draft, cancelled, or removed."
          action={<ButtonLink to="/contests">Back to contests</ButtonLink>}
        />
      </div>
    )
  }

  if (!joined && !isAdmin) {
    return (
      <div className="mx-auto w-full max-w-[1440px] px-4 py-8 sm:px-6 lg:px-8">
        <EmptyState
          title="Join the contest to enter the workspace"
          description={`“${contest.title}” is ${displayStatus === 'upcoming' ? 'upcoming' : displayStatus === 'running' ? 'running now' : 'over'}. Register first, then come back here to solve.`}
          action={<ButtonLink to={`/contests/${contest.id}`}>Go to the contest page</ButtonLink>}
        />
      </div>
    )
  }

  const countdownTarget =
    displayStatus === 'upcoming'
      ? contest.startAt?.toMillis() ?? null
      : displayStatus === 'running'
        ? contest.endAt?.toMillis() ?? null
        : null
  const countdownLabel =
    displayStatus === 'upcoming' ? 'Starts in' : displayStatus === 'running' ? 'Ends in' : ''

  const unlockAt = selectedEntry?.availableAt?.toMillis() ?? null
  const lockedByTime = !running && !ended && !isAdmin
  const lockedByUnlock = unlockAt !== null && nowMs < unlockAt && !isAdmin
  const problemLocked = lockedByTime || lockedByUnlock

  const submitDisabledReason = isAdmin
    ? 'Admins can view the workspace but cannot submit — submissions are for registered participants.'
    : ended
      ? 'This contest has ended — submissions are closed. Your history and the final standings are below.'
      : displayStatus === 'upcoming'
        ? 'The contest has not started yet — submitting opens when it starts.'
        : problemLocked
          ? 'This problem is locked for now.'
          : null

  const tabButton = (value: Tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(value)}
      aria-current={tab === value ? 'page' : undefined}
      className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
        tab === value
          ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
          : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700'
      }`}
    >
      {label}
    </button>
  )

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Link
            to={`/contests/${contest.id}`}
            className="truncate text-xl font-bold tracking-tight text-zinc-900 hover:underline dark:text-white"
          >
            {contest.title}
          </Link>
          <Badge tone={statusTone[displayStatus]}>
            {displayStatus === 'running' ? 'Live now' : displayStatus === 'upcoming' ? 'Upcoming' : 'Ended'}
          </Badge>
          {isAdmin && <Badge tone="blue">Admin view</Badge>}
          {ownRow && (
            <span className="rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
              You: {ownRow.solvedCount} solved ·{' '}
              {contest.scoring?.type === 'points'
                ? `${ownRow.points} pts`
                : `${ownRow.penaltyMinutes}m penalty`}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {countdownTarget !== null && (
            <span className="rounded-lg bg-zinc-100 px-3 py-1.5 font-mono text-sm font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
              {countdownLabel} {formatCountdown(countdownTarget, nowMs)}
            </span>
          )}
          {ended && (
            <span className="rounded-lg bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              Final standings
            </span>
          )}
          <ButtonLink to={`/contests/${contest.id}`} variant="outline" size="sm">
            Exit contest
          </ButtonLink>
        </div>
      </div>
      {!clockSynced && countdownTarget !== null && (
        <p className="mt-2 text-xs text-zinc-400 dark:text-zinc-500">
          Syncing the contest clock with the server…
        </p>
      )}

      {ended && (
        <p role="status" className="mt-4 rounded-lg bg-zinc-100 px-4 py-3 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
          This contest has ended. Submissions are closed and the standings below are final.
          Your submission history is preserved.
        </p>
      )}
      {displayStatus === 'upcoming' && (
        <p role="status" className="mt-4 rounded-lg bg-blue-50 px-4 py-3 text-sm text-blue-800 dark:bg-blue-950 dark:text-blue-200">
          This contest has not started yet. Problems unlock when it starts
          {contest.startAt ? ` — ${formatDhaka(contest.startAt)}` : ''}. You can look
          around the workspace now; submitting opens at the start time.
        </p>
      )}

      {/* Tabs */}
      <div className="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Workspace sections">
        {tabButton('problems', `Problems (${sortedEntries.length})`)}
        {tabButton('standings', 'Standings')}
        {tabButton('submissions', `My submissions (${ownContestSubmissions.length})`)}
      </div>

      {tab === 'standings' && (
        <section className="mt-5 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              Standings {ended ? '(final)' : '(live)'}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  exportStandingsPdf({
                    contest,
                    rows: standingsRows,
                    statusLabel: ended
                      ? 'Final standings'
                      : running
                        ? 'Live standings'
                        : 'Upcoming',
                  })
                }
              >
                Download PDF
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  exportStandingsPng({
                    contest,
                    rows: standingsRows,
                    statusLabel: ended
                      ? 'Final standings'
                      : running
                        ? 'Live standings'
                        : 'Upcoming',
                  })
                }
              >
                Download PNG
              </Button>
            </div>
          </div>
          {standings && standings.updatedAtMs > 0 && (
            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
              Last updated {formatDhaka(new Date(standings.updatedAtMs))}
              {!ended && ' — updates automatically when submissions are judged.'}
            </p>
          )}
          {!standings && (
            <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
              No submissions have been judged yet — the table shows every
              registered participant at zero and fills in live.
            </p>
          )}
          <StandingsTable
            rows={standingsRows}
            problems={contest.contestProblems}
            scoring={contest.scoring}
            highlightUserId={user?.uid ?? null}
          />
        </section>
      )}

      {tab === 'submissions' && (
        <section className="mt-5 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            My submissions in this contest
          </h2>
          {ownContestSubmissions.length === 0 ? (
            <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
              No submissions yet in this contest. Submissions you make from the
              problem page during the contest window count here too.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
              {ownContestSubmissions.map((submission) => {
                const entry = sortedEntries.find((e) => e.problemId === submission.problemId)
                return (
                  <li key={submission.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      {entry && (
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-900 text-[11px] font-bold text-white dark:bg-white dark:text-zinc-900">
                          {entry.letter}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => selectProblem(submission.problemId)}
                        className="truncate font-medium text-zinc-900 hover:underline dark:text-white"
                      >
                        {submission.problemTitle}
                      </button>
                      <span className="text-zinc-500 dark:text-zinc-400">
                        {submission.language} · {submission.createdAt ? formatDhaka(submission.createdAt) : '—'}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {submission.score ? (
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">{submission.score} pts</span>
                      ) : null}
                      <Badge
                        tone={
                          submission.status === 'accepted'
                            ? 'green'
                            : submission.status === 'pending' || submission.status === 'judging'
                              ? 'blue'
                              : 'red'
                        }
                      >
                        {SUBMISSION_STATUS_LABEL[submission.status] ?? submission.verdict}
                      </Badge>
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      )}

      {tab === 'problems' && (
        <div className="mt-5 grid gap-6 lg:grid-cols-4">
          {/* Sidebar: problem list */}
          <nav
            className="lg:col-span-1"
            aria-label="Contest problems"
          >
            <ul className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
              {sortedEntries.map((entry) => {
                const problem = problems.get(entry.problemId) ?? null
                const status = problemAttemptStatus(
                  ownScoringSubmissions,
                  entry.problemId,
                  windowStartMs,
                  windowEndMs,
                )
                const badge = statusBadge[status]
                const selected = entry.problemId === selectedProblemId
                return (
                  <li key={entry.problemId} className="shrink-0 lg:shrink">
                    <button
                      type="button"
                      onClick={() => selectProblem(entry.problemId)}
                      aria-current={selected ? 'true' : undefined}
                      className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors ${
                        selected
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900'
                          : 'border-zinc-200 bg-white text-zinc-900 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:text-white dark:hover:border-zinc-700'
                      }`}
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-xs font-bold ${
                          selected
                            ? 'bg-white text-zinc-900 dark:bg-zinc-900 dark:text-white'
                            : 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                        }`}
                      >
                        {entry.letter}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {problem?.title ?? 'Problem unavailable'}
                        </span>
                        <span
                          className={`block text-xs ${
                            selected
                              ? 'opacity-80'
                              : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          {entry.points} pts · {badge.label}
                        </span>
                      </span>
                      <span
                        className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                          status === 'accepted'
                            ? 'bg-emerald-500'
                            : status === 'attempted'
                              ? 'bg-amber-500'
                              : 'bg-zinc-300 dark:bg-zinc-600'
                        }`}
                        title={badge.label}
                      />
                    </button>
                  </li>
                )
              })}
            </ul>
            {sortedEntries.length === 0 && (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                No problems have been added to this contest yet.
              </p>
            )}
          </nav>

          {/* Main: statement + editor */}
          <div className="space-y-6 lg:col-span-3">
            {!selectedEntry ? (
              <EmptyState
                title="No problem selected"
                description="Choose a problem from the list to start solving."
              />
            ) : problemLocked ? (
              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                  {selectedEntry.letter}. {selectedProblem?.title ?? 'Problem unavailable'}
                </h2>
                <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
                  {lockedByUnlock && unlockAt !== null
                    ? `This problem unlocks at ${formatDhaka(new Date(unlockAt))}.`
                    : 'This problem is available when the contest starts.'}
                </p>
              </section>
            ) : selectedProblem ? (
              <>
                <div>
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-md bg-zinc-900 text-sm font-bold text-white dark:bg-white dark:text-zinc-900">
                      {selectedEntry.letter}
                    </span>
                    <h2 className="text-2xl font-bold tracking-tight text-zinc-900 dark:text-white">
                      {selectedProblem.title}
                    </h2>
                    <Badge tone="zinc">{selectedProblem.difficulty}</Badge>
                    <span className="text-sm text-zinc-500 dark:text-zinc-400">
                      {selectedEntry.points} pts · {selectedProblem.timeLimitMs} ms ·{' '}
                      {selectedProblem.memoryLimitMb} MB
                    </span>
                  </div>
                  <ProblemStatement problem={selectedProblem} />
                </div>
                <ContestEditor
                  key={selectedProblem.id}
                  problem={selectedProblem}
                  contestId={contest.id}
                  submitDisabled={submitDisabledReason !== null}
                  submitDisabledReason={submitDisabledReason}
                  onSubmitted={() => setRefreshNonce((n) => n + 1)}
                />
              </>
            ) : (
              <EmptyState
                title="Problem unavailable"
                description="This problem could not be loaded. It may have been removed or unpublished."
              />
            )}
          </div>
        </div>
      )}

      <div className="mt-6 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setTab('standings')}>
          View standings
        </Button>
        <ButtonLink to={`/contests/${contest.id}`} variant="ghost" size="sm">
          ← Back to contest overview
        </ButtonLink>
      </div>
    </div>
  )
}
