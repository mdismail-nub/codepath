import Editor, { type OnMount } from '@monaco-editor/react'
import { addDoc, collection, doc, getDoc, serverTimestamp } from 'firebase/firestore'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button, ButtonLink } from '../components/Button'
import { PageContainer } from '../components/Layout'
import { EmptyState, Spinner } from '../components/StatCard'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../contexts/ThemeContext'
import { db } from '../lib/firebase'
import {
  JudgeError,
  SUBMISSION_STATUS_CLASS,
  SUBMISSION_STATUS_LABEL,
  callJudge,
  type RunResponse,
  type SubmitResponse,
} from '../lib/judge'
import { DEFAULT_LANGUAGE_KEY, LANGUAGES, getLanguage } from '../lib/languages'
import { fetchUserProblemSubmissions, mapProblem } from '../lib/queries'
import type { Problem, SubmissionStatus } from '../lib/types'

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

const EDITOR_HEIGHTS = { sm: 320, md: 480, lg: 640 } as const
type EditorSize = keyof typeof EDITOR_HEIGHTS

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

function VerdictBadge({ verdict }: { verdict: SubmissionStatus }) {
  const tone =
    verdict === 'accepted'
      ? 'green'
      : verdict === 'pending' || verdict === 'judging'
        ? 'amber'
        : 'red'
  return <Badge tone={tone}>{SUBMISSION_STATUS_LABEL[verdict]}</Badge>
}

export function ProblemDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { user, profile } = useAuth()
  const { theme } = useTheme()
  const navigate = useNavigate()
  const isAdmin = profile?.role === 'admin'

  const [problem, setProblem] = useState<Problem | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [solved, setSolved] = useState(false)
  const [attempted, setAttempted] = useState(false)

  const [languageKey, setLanguageKey] = useState(DEFAULT_LANGUAGE_KEY)
  const [code, setCode] = useState(getLanguage(DEFAULT_LANGUAGE_KEY).starter)
  const [editorSize, setEditorSize] = useState<EditorSize>('md')
  const [starterNotice, setStarterNotice] = useState<string | null>(null)
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null)

  const [running, setRunning] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [runResult, setRunResult] = useState<RunResponse | null>(null)
  const [submitResult, setSubmitResult] = useState<SubmitResponse | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const language = getLanguage(languageKey)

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

  const handleLanguageChange = (nextKey: string) => {
    const prevStarter = getLanguage(languageKey).starter
    const next = getLanguage(nextKey)
    setLanguageKey(nextKey)
    setStarterNotice(null)
    // Only auto-load the starter when the editor is empty or still holds the
    // previous language's starter — never wipe code the user has written.
    if (code.trim() === '' || code === prevStarter) {
      setCode(next.starter)
    } else {
      setStarterNotice(
        `Kept your code — the ${next.name} starter was not loaded over it.`,
      )
    }
  }

  const handleLoadStarter = () => {
    setCode(language.starter)
    setStarterNotice(null)
  }

  const handleFormat = () => {
    editorRef.current?.getAction('editor.action.formatDocument')?.run()
  }

  const handleRun = async (event: FormEvent) => {
    event.preventDefault()
    if (!user || !problem) return
    setSubmitError(null)
    setSubmitResult(null)
    setRunning(true)
    try {
      const result = (await callJudge({
        problemId: problem.id,
        languageKey,
        source: code,
        mode: 'run',
      })) as RunResponse
      setRunResult(result)
    } catch (err) {
      setSubmitError(
        err instanceof JudgeError
          ? err.message
          : 'Could not run your code. Please try again.',
      )
    } finally {
      setRunning(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!user || !problem) return
    setSubmitError(null)
    setRunResult(null)
    setSubmitResult(null)
    setSubmitting(true)
    try {
      // The submission document is created first in 'pending'; the judge
      // function updates it with the real verdict (the client never writes
      // a verdict itself).
      const ref = await addDoc(collection(db, 'submissions'), {
        userId: user.uid,
        problemId: problem.id,
        problemTitle: problem.title,
        problemCode: problem.problemCode,
        language: language.name,
        languageKey,
        code,
        status: 'pending',
        verdict: 'Pending',
        createdAt: serverTimestamp(),
      })
      const result = (await callJudge({
        problemId: problem.id,
        languageKey,
        source: code,
        mode: 'submit',
        submissionId: ref.id,
      })) as SubmitResponse
      setSubmitResult({ ...result, submissionId: ref.id })
      setAttempted(true)
      if (result.verdict === 'accepted') setSolved(true)
    } catch (err) {
      setSubmitError(
        err instanceof JudgeError
          ? err.message
          : 'Could not submit your solution. Please try again.',
      )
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
              <div className="mt-4 space-y-4">
                <div className="flex flex-wrap gap-2">
                  <div className="min-w-0 flex-1">
                    <label htmlFor="language" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      Language
                    </label>
                    <select
                      id="language"
                      value={languageKey}
                      onChange={(e) => handleLanguageChange(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                    >
                      {LANGUAGES.map((lang) => (
                        <option key={lang.key} value={lang.key}>
                          {lang.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="editor-size" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      Editor size
                    </label>
                    <select
                      id="editor-size"
                      value={editorSize}
                      onChange={(e) => setEditorSize(e.target.value as EditorSize)}
                      className="mt-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                    >
                      <option value="sm">Small</option>
                      <option value="md">Medium</option>
                      <option value="lg">Large</option>
                    </select>
                  </div>
                </div>

                {starterNotice && (
                  <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                    {starterNotice}{' '}
                    <button
                      type="button"
                      onClick={handleLoadStarter}
                      className="font-medium underline underline-offset-2"
                    >
                      Load {language.name} starter
                    </button>
                  </p>
                )}

                <div className="overflow-hidden rounded-lg border border-zinc-300 dark:border-zinc-700">
                  <Editor
                    height={EDITOR_HEIGHTS[editorSize]}
                    language={language.monacoLanguage}
                    value={code}
                    onChange={(value) => setCode(value ?? '')}
                    onMount={(editor) => {
                      editorRef.current = editor
                    }}
                    theme={theme === 'dark' ? 'vs-dark' : 'light'}
                    options={{
                      minimap: { enabled: false },
                      fontSize: 14,
                      lineNumbers: 'on',
                      tabSize: languageKey === 'python3' ? 4 : 2,
                      insertSpaces: true,
                      wordWrap: 'on',
                      scrollBeyondLastLine: false,
                      automaticLayout: true,
                    }}
                  />
                </div>

                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" onClick={handleFormat}>
                    Format code
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleRun}
                    disabled={running || submitting}
                  >
                    {running ? 'Running…' : 'Run samples'}
                  </Button>
                  <Button
                    type="button"
                    onClick={handleSubmit}
                    disabled={running || submitting}
                  >
                    {submitting ? 'Judging…' : 'Submit solution'}
                  </Button>
                </div>
                <p className="text-xs text-zinc-400 dark:text-zinc-500">
                  Run executes your code against the sample test cases. Submit runs it
                  against the full hidden test suite in a sandbox and records the verdict.
                </p>

                {submitError && (
                  <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
                    {submitError}
                  </p>
                )}

                {runResult && (
                  <div className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-zinc-900 dark:text-white">
                        Run result
                      </span>
                      <VerdictBadge verdict={runResult.verdict} />
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        {runResult.passedCases}/{runResult.totalCases} samples passed
                        {runResult.timeMs !== null && ` · ${runResult.timeMs} ms`}
                        {runResult.memoryKb !== null && ` · ${Math.round(runResult.memoryKb / 1024)} MB`}
                      </span>
                    </div>
                    {runResult.cases.map((c) => (
                      <div key={c.index} className="rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-800/60">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-zinc-900 dark:text-white">
                            Sample {c.index + 1}
                          </span>
                          <VerdictBadge verdict={c.verdict} />
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            {c.timeMs !== null && `${c.timeMs} ms`}
                            {c.memoryKb !== null && ` · ${Math.round(c.memoryKb / 1024)} MB`}
                          </span>
                        </div>
                        {c.stdout !== '' && (
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-zinc-700 dark:text-zinc-300">
                            {c.stdout}
                          </pre>
                        )}
                        {c.compileOutput !== '' && (
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-red-700 dark:text-red-300">
                            {c.compileOutput}
                          </pre>
                        )}
                        {c.stderr !== '' && (
                          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-xs text-red-700 dark:text-red-300">
                            {c.stderr}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {submitResult && (
                  <div className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-zinc-900 dark:text-white">
                        Submission result
                      </span>
                      <VerdictBadge verdict={submitResult.verdict} />
                    </div>
                    <dl className="grid grid-cols-2 gap-2 text-sm">
                      <div>
                        <dt className="text-zinc-500 dark:text-zinc-400">Submission ID</dt>
                        <dd className="font-mono text-xs text-zinc-900 dark:text-white">
                          {submitResult.submissionId}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-zinc-500 dark:text-zinc-400">Score</dt>
                        <dd className="font-medium text-zinc-900 dark:text-white">
                          {submitResult.score} / {problem.points}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-zinc-500 dark:text-zinc-400">Cases passed</dt>
                        <dd className="font-medium text-zinc-900 dark:text-white">
                          {submitResult.passedCases}/{submitResult.totalCases}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-zinc-500 dark:text-zinc-400">Time / Memory</dt>
                        <dd className="font-medium text-zinc-900 dark:text-white">
                          {submitResult.timeMs !== null ? `${submitResult.timeMs} ms` : '—'}
                          {' / '}
                          {submitResult.memoryKb !== null
                            ? `${Math.round(submitResult.memoryKb / 1024)} MB`
                            : '—'}
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap gap-2">
                      {submitResult.cases.map((c) => (
                        <span
                          key={c.index}
                          title={`Case ${c.index + 1}: ${SUBMISSION_STATUS_LABEL[c.verdict]}`}
                          className={`rounded-md px-2 py-1 font-mono text-xs ${SUBMISSION_STATUS_CLASS[c.verdict]} bg-zinc-100 dark:bg-zinc-800`}
                        >
                          #{c.index + 1} {c.passed ? '✓' : '✗'}
                        </span>
                      ))}
                    </div>
                    {(submitResult.compileOutput !== '' || submitResult.stderr !== '') && (
                      <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-zinc-50 p-3 font-mono text-xs text-red-700 dark:bg-zinc-800/60 dark:text-red-300">
                        {submitResult.compileOutput !== ''
                          ? submitResult.compileOutput
                          : submitResult.stderr}
                      </pre>
                    )}
                    <Link
                      to="/submissions"
                      className="inline-block text-sm font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
                    >
                      View all submissions →
                    </Link>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </PageContainer>
  )
}
