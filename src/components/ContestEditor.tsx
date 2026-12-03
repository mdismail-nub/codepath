import Editor, { type OnMount } from '@monaco-editor/react'
import { addDoc, collection, serverTimestamp } from 'firebase/firestore'
import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../contexts/ThemeContext'
import { db } from '../lib/firebase'
import { getEditorOptions } from '../lib/editorOptions'
import {
  JudgeError,
  SUBMISSION_STATUS_CLASS,
  SUBMISSION_STATUS_LABEL,
  callJudge,
  type RunResponse,
  type SubmitResponse,
} from '../lib/judge'
import { DEFAULT_LANGUAGE_KEY, LANGUAGES, getLanguage } from '../lib/languages'
import type { Problem, SubmissionStatus } from '../lib/types'
import { Badge } from './Badge'
import { Button } from './Button'

const EDITOR_HEIGHTS = { sm: 320, md: 480, lg: 640 } as const
type EditorSize = keyof typeof EDITOR_HEIGHTS

function VerdictBadge({ verdict }: { verdict: SubmissionStatus }) {
  const tone =
    verdict === 'accepted'
      ? 'green'
      : verdict === 'pending' || verdict === 'judging'
        ? 'amber'
        : 'red'
  return <Badge tone={tone}>{SUBMISSION_STATUS_LABEL[verdict]}</Badge>
}

/**
 * Code editor with Run / Submit, shared by the problem page and the
 * contest workspace.
 *
 * - `contestId`: when set, the created submission is tagged with the
 *   contest and the judge function validates it (contest exists, problem
 *   is in it, caller is registered, contest is running) and recomputes
 *   that contest's standings after judging.
 * - `submitDisabled` / `submitDisabledReason`: the workspace disables
 *   submitting before the contest starts and after it ends (the judge
 *   function and the Firestore rules enforce the same window server-side).
 * - `onSubmitted`: fired with the judge's response after a successful
 *   submit, so the parent can refresh its own submission lists.
 *
 * The submission document is created first in 'pending'; the judge
 * function updates it with the real verdict (the client never writes a
 * verdict itself).
 */
export function ContestEditor({
  problem,
  contestId,
  submitDisabled = false,
  submitDisabledReason,
  onSubmitted,
}: {
  problem: Problem
  contestId?: string | null
  submitDisabled?: boolean
  submitDisabledReason?: string | null
  onSubmitted?: (result: SubmitResponse) => void
}) {
  const { user } = useAuth()
  const { theme } = useTheme()
  const navigate = useNavigate()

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
        contestId: contestId ?? undefined,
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
    if (!user || !problem || submitDisabled) return
    setSubmitError(null)
    setRunResult(null)
    setSubmitResult(null)
    setSubmitting(true)
    try {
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
        ...(contestId ? { contestId } : {}),
        createdAt: serverTimestamp(),
      })
      const result = (await callJudge({
        problemId: problem.id,
        languageKey,
        source: code,
        mode: 'submit',
        submissionId: ref.id,
        contestId: contestId ?? undefined,
      })) as SubmitResponse
      const withId = { ...result, submissionId: ref.id }
      setSubmitResult(withId)
      if (onSubmitted) onSubmitted(withId)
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

  if (!user) {
    return (
      <section
        className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
        aria-label="Submit a solution"
      >
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Submit a solution</h2>
        <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
          Log in to submit a solution for this problem.
        </p>
        <Button className="mt-4" onClick={() => navigate('/login')}>
          Log in to submit
        </Button>
      </section>
    )
  }

  return (
    <section
      className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
      aria-label="Submit a solution"
    >
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Submit a solution</h2>
      <div className="mt-4 space-y-4">
        <div className="flex flex-wrap gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor="ce-language" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Language
            </label>
            <select
              id="ce-language"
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
            <label htmlFor="ce-editor-size" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Editor size
            </label>
            <select
              id="ce-editor-size"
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
            // Shared options (src/lib/editorOptions.ts): Enter keeps
            // auto-indenting, but pasted code is inserted verbatim
            // (no second indent pass) and tabSize is authoritative.
            options={getEditorOptions(languageKey)}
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
            disabled={running || submitting || submitDisabled}
          >
            {submitting ? 'Judging…' : 'Submit solution'}
          </Button>
        </div>
        {submitDisabled && submitDisabledReason && (
          <p role="status" className="rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
            {submitDisabledReason}
          </p>
        )}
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
            <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-zinc-500 dark:text-zinc-400">Submission ID</dt>
                <dd className="break-all font-mono text-xs text-zinc-900 dark:text-white">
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
            {(submitResult.verdict === 'compilation-error' ||
              submitResult.verdict === 'runtime-error') && (
              <p className="rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">
                Compiler and runtime output from hidden test cases is withheld. Use{' '}
                <span className="font-medium">Run samples</span> to inspect diagnostics against
                the sample cases.
              </p>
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
    </section>
  )
}
