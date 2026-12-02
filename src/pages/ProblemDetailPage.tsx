import { addDoc, collection, doc, getDoc, serverTimestamp } from 'firebase/firestore'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { db } from '../lib/firebase'
import { fetchUserProblemSubmissions, mapProblem } from '../lib/queries'
import type { Problem } from '../lib/types'

const LANGUAGES = ['C++', 'Python', 'Java', 'JavaScript', 'C', 'Go']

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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 first:mt-0">
      <h2 className="text-base font-semibold text-zinc-900 dark:text-white">{title}</h2>
      <div className="mt-2 text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
        {children}
      </div>
    </section>
  )
}

export function ProblemDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile } = useAuth()
  const navigate = useNavigate()
  const isAdmin = profile?.role === 'admin'

  const [problem, setProblem] = useState<Problem | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [solved, setSolved] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [language, setLanguage] = useState('C++')
  const [code, setCode] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    if (!id) return
    let cancelled = false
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
  }, [id])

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

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!user || !problem) return
    setSubmitError(null)
    setMessage(null)
    setSubmitting(true)
    try {
      await addDoc(collection(db, 'submissions'), {
        userId: user.uid,
        problemId: problem.id,
        problemTitle: problem.title,
        language,
        code,
        status: 'pending',
        verdict: 'Queued — judging is not implemented yet in this phase.',
        createdAt: serverTimestamp(),
      })
      setMessage(
        'Solution submitted. It is queued as “pending” — the judging engine arrives in a later phase, so no verdict is produced yet.',
      )
      setCode('')
      setAttempted(true)
    } catch {
      setSubmitError('Could not submit your solution. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <PageContainer>
        <Spinner label="Loading problem…" />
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
          <div className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
            <Section title="Description">
              <p className="whitespace-pre-wrap">{problem.description}</p>
            </Section>

            {problem.inputFormat && (
              <Section title="Input format">
                <p className="whitespace-pre-wrap">{problem.inputFormat}</p>
              </Section>
            )}

            {problem.outputFormat && (
              <Section title="Output format">
                <p className="whitespace-pre-wrap">{problem.outputFormat}</p>
              </Section>
            )}

            {problem.constraints && (
              <Section title="Constraints">
                <p className="whitespace-pre-wrap">{problem.constraints}</p>
              </Section>
            )}

            <Section title={`Sample test cases (${problem.sampleTestCases.length})`}>
              {problem.sampleTestCases.length === 0 ? (
                <p className="text-zinc-400 dark:text-zinc-500">
                  No sample test cases have been added yet.
                </p>
              ) : (
                <div className="space-y-4">
                  {problem.sampleTestCases.map((sample, index) => (
                    <div
                      key={index}
                      className="rounded-lg border border-zinc-200 dark:border-zinc-800"
                    >
                      <div className="grid sm:grid-cols-2">
                        <div className="border-b border-zinc-200 px-4 py-3 sm:border-b-0 sm:border-r dark:border-zinc-800">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                            Sample input {index + 1}
                          </h3>
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-sm text-zinc-800 dark:text-zinc-200">
                            {sample.input}
                          </pre>
                        </div>
                        <div className="px-4 py-3">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                            Sample output {index + 1}
                          </h3>
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-sm text-zinc-800 dark:text-zinc-200">
                            {sample.output}
                          </pre>
                        </div>
                      </div>
                      {sample.explanation && (
                        <p className="border-t border-zinc-200 px-4 py-3 text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                          <span className="font-medium text-zinc-700 dark:text-zinc-300">
                            Explanation:{' '}
                          </span>
                          {sample.explanation}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <div className="mt-6 flex flex-wrap gap-2">
              {problem.tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* Limits + submit */}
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

          <section
            className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
            aria-label="Submit a solution"
          >
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Submit a solution</h2>
            {!user ? (
              <div className="mt-4">
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  Log in to submit a solution for this problem.
                </p>
                <Button className="mt-4" onClick={() => navigate('/login')}>
                  Log in to submit
                </Button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-4 space-y-4">
                <div>
                  <label htmlFor="language" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Language
                  </label>
                  <select
                    id="language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                  >
                    {LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="code" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Your code
                  </label>
                  <textarea
                    id="code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    required
                    rows={12}
                    spellCheck={false}
                    placeholder="// Write your solution here"
                    className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-sm text-zinc-900 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:ring-zinc-700"
                  />
                </div>
                {message && (
                  <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                    {message}
                  </p>
                )}
                {submitError && (
                  <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                    {submitError}
                  </p>
                )}
                <Button type="submit" className="w-full" disabled={submitting}>
                  {submitting ? 'Submitting…' : 'Submit solution'}
                </Button>
                <p className="text-xs text-zinc-400 dark:text-zinc-500">
                  Submissions are stored in Firestore with status “pending”. The judging engine
                  (compiling, running, and verdicts) is intentionally out of scope for this
                  foundation phase.
                </p>
              </form>
            )}
          </section>
        </div>
      </div>
    </PageContainer>
  )
}
