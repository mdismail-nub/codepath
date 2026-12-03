import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { ConfirmModal } from '../components/ConfirmModal'
import { ContestWizard } from '../components/ContestWizard'
import { PageContainer } from '../components/Layout'
import { StandingsTable } from '../components/StandingsTable'
import { EmptyState, Spinner, StatCard } from '../components/StatCard'
import { db } from '../lib/firebase'
import {
  buildParticipantCsv,
  chunkProblemIds,
  computeDisplayStatus,
  contestInviteUrl,
  copyText,
  countContestSubmissions,
  countUniqueParticipants,
  downloadCsv,
  generateAccessCode,
  getLifecycle,
  hashAccessCode,
  type ParticipantCsvRow,
} from '../lib/contests'
import { mapContest, fetchAllProblems } from '../lib/queries'
import { computeStandings, scoringConfigFor } from '../lib/scoring'
import { exportStandingsPdf, exportStandingsPng } from '../lib/standingsExport'
import { formatDhaka } from '../lib/time'
import type {
  Contest,
  ContestParticipant,
  Problem,
  Submission,
  UserProfile,
} from '../lib/types'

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

interface ConfirmAction {
  title: string
  message: string
  confirmLabel: string
  danger?: boolean
  action: () => Promise<void>
}

/** Admin contest dashboard: /admin/contests/:id
 *
 * Live status, times, participant/submission counts, live leaderboard
 * (onSnapshot on participants and submissions), contest controls
 * (publish / draft / edit / cancel / start now / end now / delete, all
 * destructive or mid-contest changes behind a confirmation), invitation
 * link + access-code regeneration, and participant management
 * (search, details, remove, CSV export). */
export function AdminContestPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [contest, setContest] = useState<Contest | null>(null)
  const [participants, setParticipants] = useState<ContestParticipant[]>([])
  const [submissionsByChunk, setSubmissionsByChunk] = useState<Record<number, Submission[]>>({})
  const [problems, setProblems] = useState<Problem[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  // Readiness of the live listeners (Prompt 4.1, bug 1): the stats must
  // never render from an empty snapshot as if it were the final answer.
  // Each flag flips true only when its listener has delivered its first
  // snapshot (or errored, in which case liveError explains why). The page
  // keeps its loading spinner until the contest document, the participants
  // AND every submission chunk have all reported in.
  const [participantsReady, setParticipantsReady] = useState(false)
  const [submissionsReady, setSubmissionsReady] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)
  // Bumped by the Retry button to re-attach both live listeners.
  const [listenersNonce, setListenersNonce] = useState(0)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [editStep, setEditStep] = useState(0)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [newCode, setNewCode] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [details, setDetails] = useState<Record<string, UserProfile | null>>({})
  const [expandedParticipant, setExpandedParticipant] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  // Participant documents no longer store an email address (Prompt 4.1:
  // emails stay in users/{uid} so registration lists can be readable for
  // public contests without exposing emails). Resolve emails from the
  // user profiles for search, CSV export, and display.
  const [participantEmails, setParticipantEmails] = useState<Record<string, string>>({})

  // Live contest document.
  useEffect(() => {
    if (!id) return
    const unsubscribe = onSnapshot(
      doc(db, 'contests', id),
      (snapshot) => {
        if (!snapshot.exists()) {
          setNotFound(true)
        } else {
          setContest(mapContest(snapshot.id, snapshot.data()))
        }
        setLoading(false)
      },
      () => {
        setNotFound(true)
        setLoading(false)
      },
    )
    return unsubscribe
  }, [id])

  // Live participants.
  useEffect(() => {
    if (!id) return
    setParticipantsReady(false)
    const unsubscribe = onSnapshot(
      query(collection(db, 'contestParticipants'), where('contestId', '==', id)),
      (snapshot) => {
        const list = snapshot.docs.map(
          (d) => ({ id: d.id, ...d.data() }) as ContestParticipant,
        )
        list.sort((a, b) => (a.joinedAt?.toMillis() ?? 0) - (b.joinedAt?.toMillis() ?? 0))
        setParticipants(list)
        setParticipantsReady(true)
      },
      () => {
        // A failed listener must be visible and recoverable — never a
        // silent zero. Mark ready so the page renders (with the error)
        // instead of spinning forever.
        setLiveError('Could not load the participant list for this contest.')
        setParticipantsReady(true)
      },
    )
    return unsubscribe
  }, [id, listenersNonce])

  // Live submissions for the contest's problems (chunked `in` queries).
  // The stats below render only once every chunk has delivered its first
  // snapshot: before this fix they rendered from the initial empty
  // `submissionsByChunk` while the listeners were still in flight, so the
  // first paint showed Submissions 0 / Accepted 0 / 0 pts as if final —
  // while the participants listener (attached at mount, before the contest
  // document even loaded) usually won its race and showed the right
  // participant count. The contest page never had this bug: it gates its
  // whole render on one-time fetches completing.
  const problemIdsKey = useMemo(
    () => (contest?.contestProblems ?? []).map((p) => p.problemId).join(','),
    [contest],
  )
  useEffect(() => {
    const problemIds = problemIdsKey ? problemIdsKey.split(',') : []
    const chunks = chunkProblemIds(problemIds)
    setSubmissionsByChunk({})
    setSubmissionsReady(false)
    if (chunks.length === 0) {
      setSubmissionsReady(true)
      return
    }
    // First-snapshot tracking per chunk. The effect cleanup unsubscribes
    // the old listeners, so a stale callback can never mark a new run
    // ready with another run's data.
    const readyChunks = new Set<number>()
    const markChunkReady = (chunkIndex: number) => {
      readyChunks.add(chunkIndex)
      if (readyChunks.size >= chunks.length) setSubmissionsReady(true)
    }
    const unsubscribes: Array<() => void> = []
    chunks.forEach((chunk, chunkIndex) => {
      unsubscribes.push(
        onSnapshot(
          query(collection(db, 'submissions'), where('problemId', 'in', chunk)),
          (snapshot) => {
            const list = snapshot.docs.map(
              (d) => ({ id: d.id, ...d.data() }) as Submission,
            )
            setSubmissionsByChunk((prev) => ({ ...prev, [chunkIndex]: list }))
            markChunkReady(chunkIndex)
          },
          () => {
            // Was `() => undefined` — a failed listener looked exactly
            // like "no submissions" and never recovered. Surface it and
            // mark the chunk ready so the page renders (with the error)
            // instead of spinning forever.
            setLiveError(
              'Could not load submissions for this contest. Live updates are paused.',
            )
            markChunkReady(chunkIndex)
          },
        ),
      )
    })
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
  }, [problemIdsKey, listenersNonce])

  // Problem titles for the submissions monitor and problem list.
  useEffect(() => {
    fetchAllProblems()
      .then(setProblems)
      .catch(() => setProblems([]))
  }, [])

  // Resolve participant emails from their user profiles (see the note on
  // participantEmails above). Legacy registration documents may still
  // carry an email field — that is used first when present.
  useEffect(() => {
    const missing = participants
      .filter((p) => !p.email && !participantEmails[p.userId])
      .map((p) => p.userId)
    if (missing.length === 0) return
    let cancelled = false
    Promise.all(
      missing.map(async (userId) => {
        try {
          const snapshot = await getDoc(doc(db, 'users', userId))
          return [userId, (snapshot.data()?.email as string | undefined) ?? ''] as const
        } catch {
          return [userId, ''] as const
        }
      }),
    ).then((entries) => {
      if (!cancelled) {
        setParticipantEmails((prev) => ({ ...prev, ...Object.fromEntries(entries) }))
      }
    })
    return () => {
      cancelled = true
    }
  }, [participants, participantEmails])

  const emailForParticipant = (participant: ContestParticipant): string =>
    participant.email ?? participantEmails[participant.userId] ?? ''

  const problemsById = useMemo(() => new Map(problems.map((p) => [p.id, p])), [problems])
  const participantsById = useMemo(
    () => new Map(participants.map((p) => [p.userId, p])),
    [participants],
  )

  const contestSubmissions = useMemo(() => {
    if (!contest) return []
    const all = Object.values(submissionsByChunk).flat()
    const start = contest.startAt?.toMillis() ?? 0
    const end = contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY
    // Participant-scoped (Prompt 5): only submissions by REGISTERED
    // participants count as contest activity. The 4.1 live check caught
    // the old behaviour — a submission made before the contest was even
    // created counted in the totals because it fell inside the time
    // window. A non-participant's submission to a contest problem is
    // platform activity, not contest activity; it still shows on the
    // problem page and the submissions list, just not here.
    const participantIds = new Set(participants.map((p) => p.userId))
    return all
      .filter((s) => {
        if (!participantIds.has(s.userId)) return false
        const created = s.createdAt?.toMillis() ?? 0
        return created >= start && created <= end
      })
      .sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0))
  }, [submissionsByChunk, contest, participants])

  const counts = useMemo(() => {
    if (!contest) return { total: 0, accepted: 0 }
    return countContestSubmissions(
      contestSubmissions.map((s) => ({
        userId: s.userId,
        problemId: s.problemId,
        status: s.status,
        createdAtMs: s.createdAt?.toMillis() ?? 0,
      })),
      contest.contestProblems.map((p) => p.problemId),
      contest.startAt?.toMillis() ?? 0,
      contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY,
    )
  }, [contestSubmissions, contest])

  const leaderboard = useMemo(() => {
    if (!contest) return []
    return computeStandings({
      problems: contest.contestProblems,
      participants: participants.map((p) => ({ userId: p.userId, displayName: p.displayName })),
      submissions: contestSubmissions.map((s) => ({
        userId: s.userId,
        problemId: s.problemId,
        status: s.status,
        createdAtMs: s.createdAt?.toMillis() ?? 0,
      })),
      startMs: contest.startAt?.toMillis() ?? 0,
      endMs: contest.endAt?.toMillis() ?? Number.POSITIVE_INFINITY,
      config: scoringConfigFor(contest),
    })
  }, [contest, contestSubmissions, participants])

  const displayStatus = contest ? computeDisplayStatus(contest) : 'upcoming'
  const lifecycle = contest ? getLifecycle(contest) : 'published'
  const inviteUrl = contest ? contestInviteUrl(window.location.origin, contest.id) : ''

  const runConfirm = async () => {
    if (!confirmAction) return
    setConfirmBusy(true)
    try {
      await confirmAction.action()
      setConfirmAction(null)
    } catch {
      setError('That action could not be completed. Check your permissions and try again.')
      setConfirmAction(null)
    } finally {
      setConfirmBusy(false)
    }
  }

  const updateContest = async (patch: Partial<Contest>) => {
    if (!contest) return
    await updateDoc(doc(db, 'contests', contest.id), patch)
  }

  const handleCopyLink = async () => {
    if (await copyText(inviteUrl)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } else {
      setError('Could not copy the link — copy it from the address bar instead.')
    }
  }

  const handleRegenerateCode = () => {
    if (!contest) return
    setConfirmAction({
      title: 'Generate a new access code?',
      message:
        'The current access code will stop working immediately. The new code is shown once — save it somewhere safe.',
      confirmLabel: 'Generate new code',
      action: async () => {
        const code = generateAccessCode()
        const hash = await hashAccessCode(code)
        await setDoc(
          doc(db, 'contestSecrets', contest.id),
          { accessCodeHash: hash, updatedAt: serverTimestamp() },
          { merge: true },
        )
        await updateDoc(doc(db, 'contests', contest.id), {
          requiresAccessCode: true,
          accessCodeHash: null,
        })
        setNewCode(code)
        setMessage('A new access code was generated. It is shown below — it cannot be recovered later.')
      },
    })
  }

  const handleRemoveParticipant = (participant: ContestParticipant) => {
    setConfirmAction({
      title: 'Remove participant?',
      message: `“${participant.displayName}” will be removed from this contest. Their submissions stay on the platform, but they will no longer appear in the standings.`,
      confirmLabel: 'Remove participant',
      danger: true,
      action: async () => {
        setRemovingId(participant.id)
        try {
          await deleteDoc(doc(db, 'contestParticipants', participant.id))
          setMessage(`“${participant.displayName}” was removed from the contest.`)
        } finally {
          setRemovingId(null)
        }
      },
    })
  }

  const handleViewDetails = async (participant: ContestParticipant) => {
    if (expandedParticipant === participant.id) {
      setExpandedParticipant(null)
      return
    }
    setExpandedParticipant(participant.id)
    if (details[participant.userId] === undefined) {
      try {
        const snapshot = await getDoc(doc(db, 'users', participant.userId))
        setDetails((prev) => ({
          ...prev,
          [participant.userId]: snapshot.exists()
            ? ({ uid: snapshot.id, ...(snapshot.data() as Omit<UserProfile, 'uid'>) } as UserProfile)
            : null,
        }))
      } catch {
        setDetails((prev) => ({ ...prev, [participant.userId]: null }))
      }
    }
  }

  const handleExportCsv = async () => {
    if (!contest) return
    setExporting(true)
    try {
      const rows: ParticipantCsvRow[] = []
      for (const participant of filteredParticipants) {
        let email = emailForParticipant(participant)
        if (!email) {
          try {
            const snapshot = await getDoc(doc(db, 'users', participant.userId))
            email = (snapshot.data()?.email as string | undefined) ?? ''
          } catch {
            email = ''
          }
        }
        rows.push({
          displayName: participant.displayName,
          email,
          joinedAtMs: participant.joinedAt?.toMillis() ?? null,
        })
      }
      downloadCsv(
        `${contest.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-participants.csv`,
        buildParticipantCsv(rows),
      )
    } finally {
      setExporting(false)
    }
  }

  const queryText = search.trim().toLowerCase()
  const filteredParticipants = participants.filter(
    (p) =>
      queryText.length === 0 ||
      p.displayName.toLowerCase().includes(queryText) ||
      emailForParticipant(p).toLowerCase().includes(queryText),
  )

  // Stats are live only once every listener has reported in (see the
  // readiness flags above) — until then the page keeps its loading
  // spinner instead of showing 0 as if it were the real count.
  const statsReady = participantsReady && submissionsReady

  if (notFound || (!loading && !contest)) {
    return (
      <PageContainer>
        <EmptyState
          title="Contest not found"
          description="This contest may have been removed, or the link is incorrect."
          action={<ButtonLink to="/admin">Back to admin dashboard</ButtonLink>}
        />
      </PageContainer>
    )
  }

  if (loading || !statsReady) {
    return (
      <PageContainer>
        <Spinner label="Loading contest…" />
      </PageContainer>
    )
  }

  if (!contest) {
    return (
      <PageContainer>
        <EmptyState
          title="Contest not found"
          description="This contest may have been removed, or the link is incorrect."
          action={<ButtonLink to="/admin">Back to admin dashboard</ButtonLink>}
        />
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <Link
        to="/admin"
        className="text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
      >
        ← Back to admin dashboard
      </Link>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
              {contest.title}
            </h1>
            <Badge tone={lifecycleTone[lifecycle]}>
              {lifecycle === 'draft' ? 'Draft' : lifecycle === 'cancelled' ? 'Cancelled' : 'Published'}
            </Badge>
            <Badge tone={statusTone[displayStatus]}>
              {displayStatus === 'running'
                ? 'Live now'
                : displayStatus === 'upcoming'
                  ? 'Upcoming'
                  : 'Ended'}
            </Badge>
            {contest.visibility === 'private' && <Badge tone="blue">Private</Badge>}
            {contest.isDemo && <DemoBadge />}
          </div>
          <p className="mt-2 max-w-2xl text-sm text-zinc-500 dark:text-zinc-400">
            {contest.description}
          </p>
        </div>
        <ButtonLink to={`/contests/${contest.id}`} variant="outline">
          View public page →
        </ButtonLink>
      </div>

      {message && (
        <p role="status" className="mt-4 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}
      {liveError && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {liveError}{' '}
          <button
            type="button"
            className="font-medium underline underline-offset-2"
            onClick={() => {
              setLiveError(null)
              setListenersNonce((n) => n + 1)
            }}
          >
            Retry loading live data
          </button>
        </p>
      )}

      {newCode && (
        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-5 dark:border-amber-800 dark:bg-amber-950">
          <h2 className="text-sm font-semibold text-amber-800 dark:text-amber-200">
            New access code — shown once
          </h2>
          <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
            Save this code somewhere safe. It cannot be recovered later — only
            its hash is stored.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <code className="rounded-lg bg-white px-4 py-2 font-mono text-lg font-bold tracking-widest text-zinc-900 dark:bg-zinc-900 dark:text-white">
              {newCode}
            </code>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                if (await copyText(newCode)) setMessage('Access code copied.')
              }}
            >
              Copy code
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                if (await copyText(contestInviteUrl(window.location.origin, contest.id, newCode)))
                  setMessage('Invitation link with the code copied.')
              }}
            >
              Copy invitation link (with code)
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setNewCode(null)}>
              Hide
            </Button>
          </div>
        </div>
      )}

      {editing ? (
        <div className="mt-6">
          <ContestWizard
            initial={contest}
            initialStep={editStep}
            onSaved={(_savedId, created) => {
              setEditing(false)
              setMessage(
                created?.accessCode
                  ? 'Contest updated — a new access code was generated (shown below).'
                  : 'Contest updated.',
              )
              if (created?.accessCode) setNewCode(created.accessCode)
            }}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <>
          {/* Stats — rendered only once every live listener has reported
              in (statsReady), so these are real database values, never the
              initial empty snapshot. */}
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Registered participants" value={String(countUniqueParticipants(participants))} />
            <StatCard label="Submissions" value={String(counts.total)} sub="From registered participants" />
            <StatCard label="Accepted" value={String(counts.accepted)} sub="Across all problems" />
            <StatCard label="Problems" value={String(contest.contestProblems.length)} />
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-5">
            {/* Left column: details, invite, controls, problems */}
            <div className="space-y-6 lg:col-span-3">
              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Details</h2>
                <dl className="mt-4 space-y-3 text-sm">
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Starts</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">{formatDhaka(contest.startAt)}</dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Ends</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">{formatDhaka(contest.endAt)}</dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Duration</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">{contest.durationMinutes} minutes</dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Registration deadline</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">
                      {contest.registrationDeadline ? formatDhaka(contest.registrationDeadline) : 'None — open until the contest ends'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Visibility</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">
                      {contest.visibility === 'private' ? 'Private (invitation link)' : 'Public'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Access code</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">
                      {contest.requiresAccessCode || contest.accessCodeHash
                        ? 'Set (stored server-side only)'
                        : 'Not set'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Password</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">
                      {contest.requiresPassword || contest.passwordHash
                        ? 'Set (stored server-side only)'
                        : 'Not set'}
                    </dd>
                  </div>
                  <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                    <dt className="text-zinc-500 dark:text-zinc-400">Scoring</dt>
                    <dd className="font-medium text-zinc-900 dark:text-white sm:text-right">
                      {contest.scoring?.type === 'points' ? 'Points' : 'ICPC (solved, then penalty)'}
                    </dd>
                  </div>
                  {contest.rules?.trim() && (
                    <div className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                      <dt className="text-zinc-500 dark:text-zinc-400">Rules</dt>
                      <dd className="max-w-md break-words whitespace-pre-wrap font-medium text-zinc-900 dark:text-white sm:text-right">
                        {contest.rules}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>

              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Invitation</h2>
                <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                  Share this link. Participants log in or register, then join.
                  {contest.visibility === 'private'
                    ? ' Private contests do not appear on the public list.'
                    : ''}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-lg bg-zinc-100 px-3 py-2 font-mono text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                    {inviteUrl}
                  </code>
                  <Button variant="secondary" size="sm" onClick={handleCopyLink}>
                    {copied ? 'Copied ✓' : 'Copy invitation link'}
                  </Button>
                </div>
                {contest.visibility === 'private' && (
                  <div className="mt-3">
                    {contest.requiresAccessCode || contest.accessCodeHash ? (
                      <p className="text-sm text-zinc-500 dark:text-zinc-400">
                        An access code is set. The code itself is not stored and
                        cannot be shown again — generate a new one if it is lost.
                      </p>
                    ) : (
                      <p className="text-sm text-zinc-500 dark:text-zinc-400">
                        No access code is set — anyone with the link who is signed
                        in can join.
                      </p>
                    )}
                    <Button variant="outline" size="sm" className="mt-2" onClick={handleRegenerateCode}>
                      {contest.requiresAccessCode || contest.accessCodeHash
                        ? 'Generate a new access code'
                        : 'Generate an access code'}
                    </Button>
                  </div>
                )}
              </section>

              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Controls</h2>
                <div className="mt-4 flex flex-wrap gap-2">
                  {lifecycle === 'draft' && (
                    <Button
                      onClick={() => {
                        setConfirmAction({
                          title: 'Publish this contest?',
                          message: 'The contest will appear on the public contests page (if public) and participants will be able to join.',
                          confirmLabel: 'Publish contest',
                          action: async () => {
                            await updateContest({ lifecycle: 'published' })
                            setMessage('Contest published.')
                          },
                        })
                      }}
                    >
                      Publish contest
                    </Button>
                  )}
                  {lifecycle === 'published' && displayStatus === 'upcoming' && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setConfirmAction({
                          title: 'Start this contest now?',
                          message: 'The start time will be moved to right now and the contest will go live immediately.',
                          confirmLabel: 'Start now',
                          action: async () => {
                            await updateContest({ startAt: Timestamp.now() })
                            setMessage('Contest started.')
                          },
                        })
                      }}
                    >
                      Start now
                    </Button>
                  )}
                  {lifecycle === 'published' && displayStatus === 'running' && (
                    <Button
                      variant="danger"
                      onClick={() => {
                        setConfirmAction({
                          title: 'End this contest now?',
                          message: 'The end time will be moved to right now. Participants will no longer be able to submit for this contest, and the standings become final.',
                          confirmLabel: 'End contest now',
                          danger: true,
                          action: async () => {
                            await updateContest({ endAt: Timestamp.now() })
                            setMessage('Contest ended.')
                          },
                        })
                      }}
                    >
                      End contest now
                    </Button>
                  )}
                  {lifecycle === 'published' && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setConfirmAction({
                          title: 'Save this contest as a draft?',
                          message:
                            displayStatus === 'running'
                              ? 'This contest is running. Saving it as a draft hides it from the public list immediately — participants who already joined keep their registrations.'
                              : 'The contest will be hidden from the public list until you publish it again.',
                          confirmLabel: 'Save as draft',
                          action: async () => {
                            await updateContest({ lifecycle: 'draft' })
                            setMessage('Contest saved as a draft.')
                          },
                        })
                      }}
                    >
                      Save as draft
                    </Button>
                  )}
                  {lifecycle !== 'cancelled' && (
                    <Button
                      variant="danger"
                      onClick={() => {
                        setConfirmAction({
                          title: 'Cancel this contest?',
                          message:
                            'The contest will be marked cancelled and hidden from the public list. Registered participants keep their registrations, but the contest will no longer run. This can be undone by publishing it again.',
                          confirmLabel: 'Cancel contest',
                          danger: true,
                          action: async () => {
                            await updateContest({ lifecycle: 'cancelled' })
                            setMessage('Contest cancelled.')
                          },
                        })
                      }}
                    >
                      Cancel contest
                    </Button>
                  )}
                  {lifecycle === 'cancelled' && (
                    <Button
                      onClick={() => {
                        setConfirmAction({
                          title: 'Publish this contest again?',
                          message: 'The cancelled contest will become published and visible again.',
                          confirmLabel: 'Publish again',
                          action: async () => {
                            await updateContest({ lifecycle: 'published' })
                            setMessage('Contest published again.')
                          },
                        })
                      }}
                    >
                      Publish again
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    onClick={() => {
                      setEditStep(0)
                      setEditing(true)
                    }}
                  >
                    Edit contest
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      setConfirmAction({
                        title: 'Delete this contest?',
                        message: `“${contest.title}” and its ${participants.length} registration(s) will be permanently deleted. Submissions made for its problems stay on the platform. This cannot be undone.`,
                        confirmLabel: 'Delete contest',
                        danger: true,
                        action: async () => {
                          const batch = writeBatch(db)
                          const snapshot = await getDocs(
                            query(
                              collection(db, 'contestParticipants'),
                              where('contestId', '==', contest.id),
                            ),
                          )
                          snapshot.docs.forEach((d) => batch.delete(d.ref))
                          batch.delete(doc(db, 'contestSecrets', contest.id))
                          batch.delete(doc(db, 'contestStandings', contest.id))
                          batch.delete(doc(db, 'contests', contest.id))
                          await batch.commit()
                          navigate('/admin')
                        },
                      })
                    }}
                  >
                    Delete contest
                  </Button>
                </div>
                <p className="mt-3 text-xs text-zinc-400 dark:text-zinc-500">
                  Changes to a running contest and destructive actions always ask
                  for confirmation first.
                </p>
              </section>

              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                    Problems ({contest.contestProblems.length})
                  </h2>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditStep(2)
                      setEditing(true)
                    }}
                  >
                    Edit problems
                  </Button>
                </div>
                {contest.contestProblems.length === 0 ? (
                  <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
                    No problems yet — add some from the contest editor.
                  </p>
                ) : (
                  <ul className="mt-4 space-y-2">
                    {[...contest.contestProblems]
                      .sort((a, b) => a.order - b.order)
                      .map((entry) => {
                        const problem = problemsById.get(entry.problemId)
                        return (
                          <li
                            key={entry.problemId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-100 px-3 py-2.5 text-sm dark:border-zinc-800"
                          >
                            <span className="flex items-center gap-2">
                              <span className="flex h-7 w-7 items-center justify-center rounded-md bg-zinc-900 text-xs font-bold text-white dark:bg-white dark:text-zinc-900">
                                {entry.letter}
                              </span>
                              <span className="font-medium text-zinc-900 dark:text-white">
                                {problem?.title ?? entry.problemId}
                              </span>
                              <span className="font-mono text-xs text-zinc-400 dark:text-zinc-500">
                                {problem?.problemCode ?? ''}
                              </span>
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400">
                              {entry.points} pts
                              {entry.availableAt
                                ? ` · unlocks ${formatDhaka(entry.availableAt)}`
                                : ''}
                            </span>
                          </li>
                        )
                      })}
                  </ul>
                )}
              </section>
            </div>

            {/* Right column: leaderboard + submissions monitor */}
            <div className="space-y-6 lg:col-span-2">
              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                    Leaderboard (live)
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        exportStandingsPdf({
                          contest,
                          rows: leaderboard,
                          statusLabel:
                            displayStatus === 'ended'
                              ? 'Final standings'
                              : displayStatus === 'running'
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
                          rows: leaderboard,
                          statusLabel:
                            displayStatus === 'ended'
                              ? 'Final standings'
                              : displayStatus === 'running'
                                ? 'Live standings'
                                : 'Upcoming',
                        })
                      }
                    >
                      Download PNG
                    </Button>
                  </div>
                </div>
                <StandingsTable
                  rows={leaderboard}
                  problems={contest.contestProblems}
                  scoring={contest.scoring}
                />
              </section>

              <section className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                  Submissions ({counts.total})
                </h2>
                {contestSubmissions.length === 0 ? (
                  <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
                    No submissions from registered participants inside the contest window yet.
                  </p>
                ) : (
                  <ul className="mt-4 max-h-96 divide-y divide-zinc-100 overflow-y-auto dark:divide-zinc-800">
                    {contestSubmissions.slice(0, 50).map((submission) => {
                      const problem = problemsById.get(submission.problemId)
                      const participant = participantsById.get(submission.userId)
                      return (
                        <li key={submission.id} className="py-2.5 text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-zinc-900 dark:text-white">
                              {problem?.title ?? submission.problemTitle}
                            </span>
                            <Badge
                              tone={
                                submission.status === 'accepted'
                                  ? 'green'
                                  : submission.status === 'pending' || submission.status === 'judging'
                                    ? 'blue'
                                    : 'red'
                              }
                            >
                              {submission.verdict || submission.status}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                            {participant?.displayName ?? submission.userId} ·{' '}
                            {submission.language} ·{' '}
                            {submission.createdAt ? formatDhaka(submission.createdAt) : '—'}
                            {submission.score ? ` · ${submission.score} pts` : ''}
                          </p>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            </div>
          </div>

          {/* Participants */}
          <section className="mt-6 rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                Participants ({countUniqueParticipants(participants)})
              </h2>
              <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by name or email…"
                  aria-label="Search participants"
                  className="w-full min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700 sm:w-auto sm:flex-initial"
                />
                <Button variant="secondary" size="sm" onClick={handleExportCsv} disabled={exporting || participants.length === 0}>
                  {exporting ? 'Exporting…' : 'Download CSV'}
                </Button>
              </div>
            </div>
            {filteredParticipants.length === 0 ? (
              <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
                {participants.length === 0
                  ? 'No participants have registered yet.'
                  : 'No participants match this search.'}
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
                {filteredParticipants.map((participant) => {
                  const profile = details[participant.userId]
                  const expanded = expandedParticipant === participant.id
                  return (
                    <li key={participant.id} className="py-3">
                      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-zinc-900 dark:text-white">
                            {participant.displayName}
                          </p>
                          <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                            {emailForParticipant(participant) || 'email not stored'} · joined{' '}
                            {participant.joinedAt ? formatDhaka(participant.joinedAt) : '—'}
                          </p>
                        </div>
                        <div className="flex gap-1.5">
                          <Button variant="outline" size="sm" onClick={() => void handleViewDetails(participant)}>
                            {expanded ? 'Hide details' : 'Details'}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={removingId === participant.id}
                            onClick={() => handleRemoveParticipant(participant)}
                          >
                            {removingId === participant.id ? 'Removing…' : 'Remove'}
                          </Button>
                        </div>
                      </div>
                      {expanded && (
                        <div className="mt-3 rounded-lg bg-zinc-50 px-4 py-3 text-sm dark:bg-zinc-800">
                          {profile === undefined ? (
                            <p className="text-zinc-500 dark:text-zinc-400">Loading profile…</p>
                          ) : profile === null ? (
                            <p className="text-zinc-500 dark:text-zinc-400">
                              No profile found for this user.
                            </p>
                          ) : (
                            <dl className="space-y-1.5">
                              <div className="flex justify-between gap-4">
                                <dt className="text-zinc-500 dark:text-zinc-400">Email</dt>
                                <dd className="font-medium text-zinc-900 dark:text-white">{profile.email}</dd>
                              </div>
                              <div className="flex justify-between gap-4">
                                <dt className="text-zinc-500 dark:text-zinc-400">Role</dt>
                                <dd className="font-medium text-zinc-900 dark:text-white">{profile.role}</dd>
                              </div>
                              <div className="flex justify-between gap-4">
                                <dt className="text-zinc-500 dark:text-zinc-400">Account created</dt>
                                <dd className="font-medium text-zinc-900 dark:text-white">
                                  {profile.createdAt ? formatDhaka(profile.createdAt) : '—'}
                                </dd>
                              </div>
                              {profile.bio && (
                                <div className="flex justify-between gap-4">
                                  <dt className="text-zinc-500 dark:text-zinc-400">Bio</dt>
                                  <dd className="max-w-md text-right font-medium text-zinc-900 dark:text-white">
                                    {profile.bio}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          )}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </>
      )}

      <ConfirmModal
        open={confirmAction !== null}
        title={confirmAction?.title ?? ''}
        message={confirmAction?.message ?? ''}
        confirmLabel={confirmAction?.confirmLabel ?? 'Confirm'}
        danger={confirmAction?.danger}
        busy={confirmBusy}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirmAction(null)}
      />
    </PageContainer>
  )
}
