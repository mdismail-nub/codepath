import {
  addDoc,
  collection,
  doc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { db } from '../lib/firebase'
import { fetchAllProblems } from '../lib/queries'
import type { Difficulty, HiddenTestCase, Problem, ProblemStatus, SampleTestCase } from '../lib/types'
import { Button } from './Button'

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700'
const labelClass = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300'
const monoClass =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:ring-zinc-700'
const errorClass = 'mt-1 text-xs text-red-600 dark:text-red-400'

interface SampleCaseInput extends SampleTestCase {
  key: string
}
interface HiddenCaseInput {
  key: string
  input: string
  output: string
}

function newKey(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function slugify(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
    reader.readAsText(file)
  })
}

interface ProblemFormProps {
  /** Problem being edited, or null to create a new one. */
  initial?: Problem | null
  /** Hidden cases of the problem being edited (loaded by the parent). */
  initialHidden?: HiddenTestCase[]
  onSaved: () => void
  onCancel: () => void
}

type Errors = Record<string, string>

export function ProblemForm({ initial, initialHidden = [], onSaved, onCancel }: ProblemFormProps) {
  const { user } = useAuth()
  const isEditing = Boolean(initial)

  const [title, setTitle] = useState(initial?.title ?? '')
  const [problemCode, setProblemCode] = useState(initial?.problemCode ?? '')
  const [codeTouched, setCodeTouched] = useState(isEditing)
  const [description, setDescription] = useState(initial?.description ?? '')
  const [difficulty, setDifficulty] = useState<Difficulty>(initial?.difficulty ?? 'Easy')
  const [tags, setTags] = useState<string[]>(initial?.tags ?? [])
  const [tagInput, setTagInput] = useState('')
  const [inputFormat, setInputFormat] = useState(initial?.inputFormat ?? '')
  const [outputFormat, setOutputFormat] = useState(initial?.outputFormat ?? '')
  const [constraints, setConstraints] = useState(initial?.constraints ?? '')
  const [samples, setSamples] = useState<SampleCaseInput[]>(
    (initial?.sampleTestCases ?? []).map((s) => ({ ...s, key: newKey() })),
  )
  const [hidden, setHidden] = useState<HiddenCaseInput[]>(
    initialHidden.map((h) => ({ key: newKey(), input: h.input, output: h.output })),
  )
  const [timeLimitMs, setTimeLimitMs] = useState(initial?.timeLimitMs ?? 1000)
  const [memoryLimitMb, setMemoryLimitMb] = useState(initial?.memoryLimitMb ?? 256)
  const [points, setPoints] = useState(initial?.points ?? 100)
  const [status, setStatus] = useState<ProblemStatus>(initial?.status ?? 'draft')
  const [errors, setErrors] = useState<Errors>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Per-field file upload: one hidden input serves every "Upload" button.
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploadTarget, setUploadTarget] = useState<{
    kind: 'sample' | 'hidden'
    key: string
    field: 'input' | 'output'
  } | null>(null)

  // Auto-suggest the next free problem code (CP-1001, CP-1002, …) for new
  // problems. Only fills the field while the admin has not edited it.
  useEffect(() => {
    if (isEditing) return
    let cancelled = false
    fetchAllProblems()
      .then((problems) => {
        if (cancelled) return
        const used = new Set(problems.map((p) => p.problemCode))
        let n = 1001
        while (used.has(`CP-${n}`)) n++
        setProblemCode((current) => (current === '' ? `CP-${n}` : current))
      })
      .catch(() => {
        if (!cancelled) setProblemCode((current) => (current === '' ? 'CP-1001' : current))
      })
    return () => {
      cancelled = true
    }
  }, [isEditing])

  const addTag = () => {
    const tag = tagInput.trim().toLowerCase()
    if (tag && !tags.includes(tag)) setTags([...tags, tag])
    setTagInput('')
  }

  const updateSample = (key: string, patch: Partial<SampleCaseInput>) =>
    setSamples(samples.map((s) => (s.key === key ? { ...s, ...patch } : s)))

  const updateHidden = (key: string, patch: Partial<HiddenCaseInput>) =>
    setHidden(hidden.map((h) => (h.key === key ? { ...h, ...patch } : h)))

  const moveToHidden = (sample: SampleCaseInput) => {
    setSamples(samples.filter((s) => s.key !== sample.key))
    setHidden([...hidden, { key: newKey(), input: sample.input, output: sample.output }])
  }

  const moveToSample = (item: HiddenCaseInput) => {
    setHidden(hidden.filter((h) => h.key !== item.key))
    setSamples([
      ...samples,
      { key: newKey(), input: item.input, output: item.output, explanation: '' },
    ])
  }

  const requestUpload = (kind: 'sample' | 'hidden', key: string, field: 'input' | 'output') => {
    setUploadTarget({ kind, key, field })
    fileInputRef.current?.click()
  }

  const handleUploadFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !uploadTarget) return
    try {
      const text = await readFileAsText(file)
      if (uploadTarget.kind === 'sample') {
        updateSample(uploadTarget.key, { [uploadTarget.field]: text } as Partial<SampleCaseInput>)
      } else {
        updateHidden(uploadTarget.key, { [uploadTarget.field]: text } as Partial<HiddenCaseInput>)
      }
    } catch {
      setSaveError(`Could not read ${file.name}.`)
    } finally {
      setUploadTarget(null)
    }
  }

  /** Bulk-upload hidden cases from .in/.out file pairs (e.g. 1.in + 1.out).
   *  A lone .txt file becomes a case with that content as input. */
  const handleBulkHiddenUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    try {
      const byBase = new Map<string, { input?: string; output?: string }>()
      for (const file of files) {
        const text = await readFileAsText(file)
        const lower = file.name.toLowerCase()
        if (lower.endsWith('.in')) {
          const base = file.name.slice(0, -3)
          byBase.set(base, { ...byBase.get(base), input: text })
        } else if (lower.endsWith('.out')) {
          const base = file.name.slice(0, -4)
          byBase.set(base, { ...byBase.get(base), output: text })
        } else {
          // Standalone file (e.g. .txt): input only, output left blank to edit.
          byBase.set(file.name, { input: text })
        }
      }
      const added: HiddenCaseInput[] = Array.from(byBase.values()).map((c) => ({
        key: newKey(),
        input: c.input ?? '',
        output: c.output ?? '',
      }))
      setHidden([...hidden, ...added])
    } catch {
      setSaveError('Could not read one of the uploaded files.')
    }
  }

  const validate = (): boolean => {
    const next: Errors = {}
    if (!title.trim()) next.title = 'Title is required.'
    if (!problemCode.trim()) next.problemCode = 'Problem ID is required.'
    else if (!/^CP-\d+$/i.test(problemCode.trim()))
      next.problemCode = 'Use the format CP-1001 (letters, a dash, then digits).'
    if (!description.trim()) next.description = 'Description is required.'
    if (!inputFormat.trim()) next.inputFormat = 'Input format is required.'
    if (!outputFormat.trim()) next.outputFormat = 'Output format is required.'
    if (samples.length === 0) next.samples = 'Add at least one sample test case.'
    else if (samples.some((s) => !s.input.trim() || !s.output.trim()))
      next.samples = 'Every sample test case needs both an input and an output.'
    if (hidden.some((h) => !h.input.trim() || !h.output.trim()))
      next.hidden = 'Every hidden test case needs both an input and an output.'
    if (!(timeLimitMs > 0)) next.timeLimitMs = 'Time limit must be greater than 0 ms.'
    if (!(memoryLimitMb > 0)) next.memoryLimitMb = 'Memory limit must be greater than 0 MB.'
    if (!(points >= 0)) next.points = 'Points cannot be negative.'
    setErrors(next)
    return Object.keys(next).length === 0
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setSaveError(null)
    if (!validate()) return
    setSubmitting(true)
    try {
      const code = problemCode.trim().toUpperCase()
      // problemCode must be unique across all problems.
      const clash = await getDocs(
        query(collection(db, 'problems'), where('problemCode', '==', code)),
      )
      if (clash.docs.some((d) => d.id !== initial?.id)) {
        setErrors((prev) => ({ ...prev, problemCode: `Problem ID ${code} is already in use.` }))
        setSubmitting(false)
        return
      }

      const problemData = {
        title: title.trim(),
        slug: slugify(title) || initial?.slug || code.toLowerCase(),
        problemCode: code,
        difficulty,
        tags,
        description: description.trim(),
        inputFormat: inputFormat.trim(),
        outputFormat: outputFormat.trim(),
        constraints: constraints.trim(),
        sampleTestCases: samples.map((s) => ({
          input: s.input,
          output: s.output,
          explanation: s.explanation ?? '',
        })),
        sampleTestCaseCount: samples.length,
        hiddenTestCaseCount: hidden.length,
        timeLimitMs,
        memoryLimitMb,
        points,
        status,
        acceptanceRate: initial?.acceptanceRate ?? 0,
        totalSubmissions: initial?.totalSubmissions ?? 0,
        isDemo: initial?.isDemo ?? false,
        updatedAt: serverTimestamp(),
      }

      let problemId: string
      if (initial) {
        problemId = initial.id
        await updateDoc(doc(db, 'problems', problemId), problemData)
      } else {
        const ref = await addDoc(collection(db, 'problems'), {
          ...problemData,
          createdBy: user?.uid ?? null,
          createdAt: serverTimestamp(),
        })
        problemId = ref.id
      }

      // Hidden test cases live only in the admin-only subcollection. Replace
      // the whole set on every save so edits and deletions persist exactly.
      const hiddenRef = collection(db, 'problems', problemId, 'hiddenTestCases')
      const existing = await getDocs(hiddenRef)
      const batch = writeBatch(db)
      existing.docs.forEach((d) => batch.delete(d.ref))
      hidden.forEach((h) => {
        batch.set(doc(hiddenRef), { input: h.input, output: h.output })
      })
      await batch.commit()

      onSaved()
    } catch {
      setSaveError('Could not save the problem. Check your permissions and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
        {isEditing ? `Edit problem ${initial?.problemCode}` : 'Create a problem'}
      </h2>

      <div className="mt-5 space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="pf-title" className={labelClass}>Title</label>
            <input id="pf-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Two Sum" className={inputClass} />
            {errors.title && <p className={errorClass}>{errors.title}</p>}
          </div>
          <div>
            <label htmlFor="pf-code" className={labelClass}>Problem ID</label>
            <input
              id="pf-code"
              value={problemCode}
              onChange={(e) => {
                setProblemCode(e.target.value)
                setCodeTouched(true)
              }}
              placeholder="CP-1001"
              className={inputClass}
            />
            {errors.problemCode && <p className={errorClass}>{errors.problemCode}</p>}
            {!codeTouched && (
              <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
                Suggested automatically — you can change it.
              </p>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="pf-description" className={labelClass}>Description</label>
          <textarea id="pf-description" rows={6} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Describe the problem in full…" className={inputClass} />
          {errors.description && <p className={errorClass}>{errors.description}</p>}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pf-input-format" className={labelClass}>Input format</label>
            <textarea id="pf-input-format" rows={3} value={inputFormat} onChange={(e) => setInputFormat(e.target.value)} placeholder="The first line contains…" className={inputClass} />
            {errors.inputFormat && <p className={errorClass}>{errors.inputFormat}</p>}
          </div>
          <div>
            <label htmlFor="pf-output-format" className={labelClass}>Output format</label>
            <textarea id="pf-output-format" rows={3} value={outputFormat} onChange={(e) => setOutputFormat(e.target.value)} placeholder="Print the answer…" className={inputClass} />
            {errors.outputFormat && <p className={errorClass}>{errors.outputFormat}</p>}
          </div>
        </div>

        <div>
          <label htmlFor="pf-constraints" className={labelClass}>Constraints</label>
          <textarea id="pf-constraints" rows={2} value={constraints} onChange={(e) => setConstraints(e.target.value)} placeholder="1 ≤ n ≤ 10^5" className={inputClass} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="pf-difficulty" className={labelClass}>Difficulty</label>
            <select id="pf-difficulty" value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)} className={inputClass}>
              <option value="Easy">Easy</option>
              <option value="Medium">Medium</option>
              <option value="Hard">Hard</option>
            </select>
          </div>
          <div>
            <label htmlFor="pf-time" className={labelClass}>Time limit (ms)</label>
            <input id="pf-time" type="number" min={1} step={100} value={timeLimitMs} onChange={(e) => setTimeLimitMs(Number(e.target.value))} className={inputClass} />
            {errors.timeLimitMs && <p className={errorClass}>{errors.timeLimitMs}</p>}
          </div>
          <div>
            <label htmlFor="pf-memory" className={labelClass}>Memory limit (MB)</label>
            <input id="pf-memory" type="number" min={1} step={16} value={memoryLimitMb} onChange={(e) => setMemoryLimitMb(Number(e.target.value))} className={inputClass} />
            {errors.memoryLimitMb && <p className={errorClass}>{errors.memoryLimitMb}</p>}
          </div>
          <div>
            <label htmlFor="pf-points" className={labelClass}>Points</label>
            <input id="pf-points" type="number" min={0} step={10} value={points} onChange={(e) => setPoints(Number(e.target.value))} className={inputClass} />
            {errors.points && <p className={errorClass}>{errors.points}</p>}
          </div>
        </div>

        <div>
          <label htmlFor="pf-status" className={labelClass}>Status</label>
          <select id="pf-status" value={status} onChange={(e) => setStatus(e.target.value as ProblemStatus)} className={inputClass}>
            <option value="draft">Draft — only admins can see it</option>
            <option value="published">Published — visible to everyone</option>
            <option value="unpublished">Unpublished — hidden from participants</option>
          </select>
        </div>

        <div>
          <span className={labelClass}>Tags</span>
          <div className="mt-1 flex gap-2">
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addTag()
                }
              }}
              placeholder="array, then press Enter"
              aria-label="Add a tag"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700"
            />
            <Button type="button" variant="secondary" onClick={addTag}>Add</Button>
          </div>
          {tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setTags(tags.filter((t) => t !== tag))}
                  title={`Remove tag ${tag}`}
                  className="rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                >
                  {tag} ×
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Sample test cases — public, stored on the problem document. */}
        <section aria-label="Sample test cases">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Sample test cases ({samples.length})
            </h3>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setSamples([...samples, { key: newKey(), input: '', output: '', explanation: '' }])}
            >
              + Add sample case
            </Button>
          </div>
          <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
            Shown to every participant on the problem page.
          </p>
          {errors.samples && <p className={errorClass}>{errors.samples}</p>}
          {samples.map((sample, index) => (
            <div key={sample.key} className="mt-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Sample {index + 1}
                </span>
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => moveToHidden(sample)}>
                    Move to hidden
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setSamples(samples.filter((s) => s.key !== sample.key))}>
                    Remove
                  </Button>
                </div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>Input</label>
                  <textarea rows={3} value={sample.input} onChange={(e) => updateSample(sample.key, { input: e.target.value })} className={monoClass} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => requestUpload('sample', sample.key, 'input')}>
                    Upload input file
                  </Button>
                </div>
                <div>
                  <label className={labelClass}>Output</label>
                  <textarea rows={3} value={sample.output} onChange={(e) => updateSample(sample.key, { output: e.target.value })} className={monoClass} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => requestUpload('sample', sample.key, 'output')}>
                    Upload output file
                  </Button>
                </div>
              </div>
              <div className="mt-3">
                <label className={labelClass}>Explanation (optional)</label>
                <input value={sample.explanation ?? ''} onChange={(e) => updateSample(sample.key, { explanation: e.target.value })} placeholder="Why this output is correct…" className={inputClass} />
              </div>
            </div>
          ))}
        </section>

        {/* Hidden test cases — admin-only subcollection, never shown to participants. */}
        <section aria-label="Hidden test cases">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Hidden test cases ({hidden.length})
            </h3>
            <div className="flex gap-2">
              <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700">
                Upload .in/.out files
                <input type="file" multiple accept=".in,.out,.txt" className="hidden" onChange={handleBulkHiddenUpload} />
              </label>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setHidden([...hidden, { key: newKey(), input: '', output: '' }])}
              >
                + Add hidden case
              </Button>
            </div>
          </div>
          <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
            Used only by the judge. Never shown to participants — they are stored in an
            admin-only subcollection and the frontend never fetches them for non-admins.
            Upload matching pairs like <code>1.in</code> / <code>1.out</code> to create
            cases in bulk.
          </p>
          {errors.hidden && <p className={errorClass}>{errors.hidden}</p>}
          {hidden.map((item, index) => (
            <div key={item.key} className="mt-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Hidden {index + 1}
                </span>
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => moveToSample(item)}>
                    Move to sample
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setHidden(hidden.filter((h) => h.key !== item.key))}>
                    Remove
                  </Button>
                </div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>Input</label>
                  <textarea rows={3} value={item.input} onChange={(e) => updateHidden(item.key, { input: e.target.value })} className={monoClass} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => requestUpload('hidden', item.key, 'input')}>
                    Upload input file
                  </Button>
                </div>
                <div>
                  <label className={labelClass}>Output</label>
                  <textarea rows={3} value={item.output} onChange={(e) => updateHidden(item.key, { output: e.target.value })} className={monoClass} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => requestUpload('hidden', item.key, 'output')}>
                    Upload output file
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </section>

        <input
          ref={fileInputRef}
          type="file"
          accept=".in,.out,.txt"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleUploadFile}
        />

        {saveError && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {saveError}
          </p>
        )}

        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Saving…' : isEditing ? 'Save changes' : 'Create problem'}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  )
}
