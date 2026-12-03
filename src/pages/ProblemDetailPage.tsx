import { doc, getDoc } from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { ButtonLink } from '../components/Button'
import { ConfigNotice } from '../components/ConfigNotice'
import { ContestEditor } from '../components/ContestEditor'
import { PageContainer } from '../components/Layout'
import { ProblemStatement } from '../components/ProblemStatement'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { db, isFirebaseConfigured } from '../lib/firebase'
import { fetchUserProblemSubmissions, mapProblem } from '../lib/queries'
import type { Problem } from '../lib/types'

const difficultyTone = {
  Easy: 'green',
  Medium: 'amber',
  Hard: 'red',
} as const

const statusTone = {
  draft: 'amber',
  published: 'green',
  unpublished: 'zinc',
} as const

export function ProblemDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile, loading: authLoading } = useAuth()
  const isAdmin = profile?.role === 'admin'

  const [problem, setProblem] = useState<Problem | null>(null)
  const [loading, setLoading] = useState(isFirebaseConfigured)
  const [notFound, setNotFound] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [solved, setSolved] = useState(false)
  const [attempted, setAttempted] = useState(false)

  useEffect(() => {
    if (!id || !isFirebaseConfigured) {
      setLoading(false)
      return
    }
    if (authLoading) return
    let cancelled = false
    setLoading(true)
    setNotFound(false)
    setUnavailable(false)
    getDoc(doc(db, 'problems', id))
      .then((snapshot) => {
        if (cancelled) return
        if (!snapshot.exists()) setNotFound(true)
        else setProblem(mapProblem(snapshot.id, snapshot.data() ?? {}))
      })
      .catch((error: unknown) => {
        if (cancelled) return
        // A draft/unpublished problem denies the read for non-admins — that
        // is the "not available" state, not a missing problem.
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          (error as { code: string }).code === 'permission-denied'
        ) {
          setUnavailable(true)
        } else {
          setNotFound(true)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, authLoading, isAdmin])

  useEffect(() => {
    if (!user || !problem) return
    let cancelled = false
    fetchUserProblemSubmissions(user.uid, problem.id)
      .then((submissions) => {
        if (cancelled) return
        setAttempted(submissions.length > 0)
        setSolved(submissions.some((s) => s.status === 'accepted'))
      })
      .catch(() => {
        // Solved state is a nicety — the page still works without it.
      })
    return () => {
      cancelled = true
    }
  }, [user, problem])

  if (loading) {
    return (
      <PageContainer>
        <Spinner label="Loading problem…" />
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

  if (unavailable) {
    return (
      <PageContainer>
        <EmptyState
          title="This problem is not available"
          description="It may be a draft or unpublished, or the link is incorrect. Published problems appear in the problem library."
          action={<ButtonLink to="/problems">Back to problems</ButtonLink>}
        />
      </PageContainer>
    )
  }

  if (notFound || !problem) {
    return (
      <PageContainer>
        <EmptyState
          title="Problem not found"
          description="This problem may have been removed, or the link is incorrect."
          action={<ButtonLink to="/problems">Back to problems</ButtonLink>}
        />
      </PageContainer>
    )
  }

  const isPreview = isAdmin && problem.status !== 'published'

  return (
    <PageContainer>
      <Link to="/problems" className="text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white">
        ← Back to problems
      </Link>

      {isPreview && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <span>
            Admin preview — this problem is <strong>{problem.status}</strong> and hidden from
            participants.
          </span>
          <ButtonLink to={`/admin/problems?edit=${problem.id}`} variant="secondary" size="sm">
            Edit problem
          </ButtonLink>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm text-zinc-400 dark:text-zinc-500">
              {problem.problemCode}
            </span>
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
              {problem.title}
            </h1>
            <Badge tone={difficultyTone[problem.difficulty]}>{problem.difficulty}</Badge>
            <Badge tone={statusTone[problem.status]}>{problem.status}</Badge>
            {problem.isDemo && <DemoBadge />}
            {solved && (
              <Badge tone="green">✓ Solved</Badge>
            )}
            {!solved && attempted && <Badge tone="amber">Attempted</Badge>}
          </div>
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
            {problem.acceptanceRate}% acceptance · {problem.totalSubmissions} submissions ·{' '}
            {problem.points} points
          </p>
        </div>
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-5">
        {/* Problem statement */}
        <section className="lg:col-span-3" aria-label="Problem statement">
          <ProblemStatement problem={problem} />
        </section>

        {/* Limits + editor + submit */}
        <div className="space-y-6 lg:col-span-2">
          <section
            className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
            aria-label="Limits"
          >
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Limits</h2>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">Time limit</dt>
                <dd className="font-medium text-zinc-900 dark:text-white">{problem.timeLimitMs} ms</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">Memory limit</dt>
                <dd className="font-medium text-zinc-900 dark:text-white">{problem.memoryLimitMb} MB</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">Points</dt>
                <dd className="font-medium text-zinc-900 dark:text-white">{problem.points}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">Sample cases</dt>
                <dd className="font-medium text-zinc-900 dark:text-white">
                  {problem.sampleTestCases.length}
                </dd>
              </div>
            </dl>
          </section>

          <ContestEditor
            problem={problem}
            onSubmitted={(result) => {
              setAttempted(true)
              if (result.verdict === 'accepted') setSolved(true)
            }}
          />
        </div>
      </div>
    </PageContainer>
  )
}
