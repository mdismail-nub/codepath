import { addDoc, collection, doc, getDoc, serverTimestamp, setDoc, Timestamp, updateDoc } from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { db } from '../lib/firebase'
import {
  contestInviteUrl,
  generateAccessCode,
  hashAccessCode,
  hashContestPassword,
  isContestRunning,
  isSafeHttpUrl,
  normalizeContestProblems,
  type ContestProblemDraft,
} from '../lib/contests'
import { dhakaWallToDate, toDatetimeLocalDhaka } from '../lib/time'
import type {
  Contest,
  ContestLifecycle,
  ContestVisibility,
  ScoringType,
} from '../lib/types'
import { Button } from './Button'
import { ConfirmModal } from './ConfirmModal'
import { ContestProblemPicker } from './ContestProblemPicker'

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-white dark:focus:ring-zinc-700'
const labelClass = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300'
const hintClass = 'mt-1 text-xs text-zinc-400 dark:text-zinc-500'

const STEPS = ['Details', 'Schedule', 'Problems', 'Access'] as const

/**
 * Multi-step contest creation / edit wizard.
 *
 * Steps: Details (name, description, optional banner URL, scoring,
 * contest rules) → Schedule
 * (start/end/duration in Asia/Dhaka, optional registration deadline) →
 * Problems (letters/points/order/unlock) → Access (visibility, optional
 * password, optional access code for private contests, registration
 * settings).
 *
 * All times are entered and interpreted as Asia/Dhaka wall time — never
 * as the browser's local timezone. Duration and end time stay in sync:
 * changing the start or the duration recomputes the end; changing the
 * end recomputes the duration.
 *
 * The banner is an image URL only — this project has no Firebase Storage
 * configured, so there is no upload.
 *
 * Access codes and passwords are never stored in plaintext: only their
 * SHA-256 hash is written to Firestore. A generated code is shown to the
 * admin exactly once (returned via onSaved) and never persisted.
 */
export function ContestWizard({
  initial = null,
  initialStep = 0,
  onSaved,
  onCancel,
}: {
  initial?: Contest | null
  /** Step to open on (used by the contest manager's "Edit problems"). */
  initialStep?: number
  onSaved: (
    contestId: string,
    created: { accessCode?: string; inviteUrl: string } | null,
    title: string,
  ) => void
  onCancel: () => void
}) {
  const isEditing = Boolean(initial)
  const wasRunning = isEditing && initial ? isContestRunning(initial) : false

  const [step, setStep] = useState(initialStep)
  const [title, setTitle] = useState(initial?.title ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [bannerUrl, setBannerUrl] = useState(initial?.bannerUrl ?? '')
  // Scoring (Prompt 5): ICPC by default — rank by solved, then penalty.
  // Points ranks by total points instead. The choice is stored on the
  // contest and read by the standings engine everywhere (admin dashboard,
  // participant page, workspace, judge function's standings document).
  const [scoringType, setScoringType] = useState<ScoringType>(
    initial?.scoring?.type ?? 'icpc',
  )
  const [rules, setRules] = useState(initial?.rules ?? '')
  const [startAt, setStartAt] = useState(toDatetimeLocalDhaka(initial?.startAt ?? null))
  const [endAt, setEndAt] = useState(toDatetimeLocalDhaka(initial?.endAt ?? null))
  const [durationMinutes, setDurationMinutes] = useState(initial?.durationMinutes ?? 120)
  const [deadline, setDeadline] = useState(
    toDatetimeLocalDhaka(initial?.registrationDeadline ?? null),
  )
  const [entries, setEntries] = useState<ContestProblemDraft[]>(
    (initial?.contestProblems ?? []).map((e) => ({ ...e })),
  )
  const [visibility, setVisibility] = useState<ContestVisibility>(
    initial?.visibility ?? 'public',
  )
  const [password, setPassword] = useState('')
  const [removePassword, setRemovePassword] = useState(false)
  const [useAccessCode, setUseAccessCode] = useState(
    Boolean(initial?.requiresAccessCode || initial?.accessCodeHash),
  )
  const [regenerateCode, setRegenerateCode] = useState(false)
  const [existingCodeHash, setExistingCodeHash] = useState<string | null>(
    initial?.accessCodeHash ?? null,
  )
  const [existingPasswordHash, setExistingPasswordHash] = useState<string | null>(
    initial?.passwordHash ?? null,
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingSave, setPendingSave] = useState<ContestLifecycle | null>(null)

  useEffect(() => {
    if (!initial?.id) return
    let cancelled = false
    getDoc(doc(db, 'contestSecrets', initial.id))
      .then((snap) => {
        if (cancelled || !snap.exists()) return
        const data = snap.data()
        if (typeof data.accessCodeHash === 'string' && data.accessCodeHash) {
          setExistingCodeHash(data.accessCodeHash)
          setUseAccessCode(true)
        }
        if (typeof data.passwordHash === 'string' && data.passwordHash) {
          setExistingPasswordHash(data.passwordHash)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [initial?.id])

  const startDate = useMemo(() => dhakaWallToDate(startAt), [startAt])
  const endDate = useMemo(() => dhakaWallToDate(endAt), [endAt])
  const deadlineDate = useMemo(() => (deadline ? dhakaWallToDate(deadline) : null), [deadline])

  const handleStartChange = (value: string) => {
    setStartAt(value)
    const start = dhakaWallToDate(value)
    if (start && durationMinutes >= 15) {
      setEndAt(toDatetimeLocalDhaka(new Date(start.getTime() + durationMinutes * 60_000)))
    }
  }

  const handleEndChange = (value: string) => {
    setEndAt(value)
    const start = dhakaWallToDate(startAt)
    const end = dhakaWallToDate(value)
    if (start && end && end > start) {
      setDurationMinutes(Math.max(15, Math.round((end.getTime() - start.getTime()) / 60_000)))
    }
  }

  const handleDurationChange = (value: number) => {
    setDurationMinutes(value)
    const start = dhakaWallToDate(startAt)
    if (start && value >= 15) {
      setEndAt(toDatetimeLocalDhaka(new Date(start.getTime() + value * 60_000)))
    }
  }

  /** Returns the step index that failed validation, or -1 when all valid. */
  const validate = (): number => {
    if (!title.trim()) {
      setError('A contest name is required.')
      return 0
    }
    if (!description.trim()) {
      setError('A description is required.')
      return 0
    }
    if (bannerUrl.trim() && !isSafeHttpUrl(bannerUrl.trim())) {
      setError('The banner must be a full image URL starting with http:// or https://.')
      return 0
    }
    if (!startDate || !endDate) {
      setError('Please choose a start and end time.')
      return 1
    }
    if (endDate <= startDate) {
      setError('The end time must be after the start time.')
      return 1
    }
    if (durationMinutes < 15) {
      setError('The duration must be at least 15 minutes.')
      return 1
    }
    if (deadline && deadlineDate && deadlineDate >= startDate) {
      setError('The registration deadline must be before the contest starts.')
      return 1
    }
    if (visibility === 'private' && password.length > 0 && password.length < 4) {
      setError('The contest password must be at least 4 characters.')
      return 3
    }
    if (visibility === 'private' && password.length > 0 && removePassword) {
      setError('Set a new password or remove the old one — not both.')
      return 3
    }
    return -1
  }

  const requestSave = (lifecycle: ContestLifecycle) => {
    setError(null)
    const badStep = validate()
    if (badStep >= 0) {
      setStep(badStep)
      return
    }
    // Editing a running contest needs an explicit confirmation.
    if (wasRunning) {
      setPendingSave(lifecycle)
      return
    }
    void doSave(lifecycle)
  }

  const doSave = async (lifecycle: ContestLifecycle) => {
    setPendingSave(null)
    setSaving(true)
    setError(null)
    try {
      const normalized = normalizeContestProblems(entries, new Map())
      const start = dhakaWallToDate(startAt)
      const end = dhakaWallToDate(endAt)
      if (!start || !end) {
        setError('Please choose a valid start and end time.')
        setSaving(false)
        return
      }

      // Access code: generated fresh when creating a private contest with
      // the option on, or when regenerating on edit. The plaintext is
      // returned to the caller to show once — it is never stored.
      let accessCodePlain: string | undefined
      let accessCodeHash: string | null = existingCodeHash
      if (visibility === 'public') {
        accessCodeHash = null
      } else if (useAccessCode) {
        if (!isEditing || regenerateCode || !existingCodeHash) {
          accessCodePlain = generateAccessCode()
          accessCodeHash = await hashAccessCode(accessCodePlain)
        }
      } else {
        accessCodeHash = null
      }

      // Password: a new value replaces the stored hash; empty keeps it
      // (unless the admin asked to remove it).
      let passwordHash: string | null = existingPasswordHash
      if (password.length > 0) {
        passwordHash = await hashContestPassword(password)
      } else if (removePassword) {
        passwordHash = null
      }
      if (visibility === 'public') passwordHash = null

      const data = {
        title: title.trim(),
        description: description.trim(),
        bannerUrl: bannerUrl.trim() || null,
        scoring: {
          type: scoringType,
          penaltyPerWrongMinutes: 20,
          compileErrorCountsAsPenalty: false,
        },
        rules: rules.trim() || null,
        status: start.getTime() > Date.now() ? 'upcoming' : 'running',
        startAt: Timestamp.fromDate(start),
        endAt: Timestamp.fromDate(end),
        durationMinutes,
        registrationDeadline: deadlineDate ? Timestamp.fromDate(deadlineDate) : null,
        lifecycle,
        visibility,
        // Hashes are isolated in admin-only contestSecrets/{contestId};
        // public/participant contest docs only carry boolean indicators.
        accessCodeHash: null,
        passwordHash: null,
        requiresAccessCode: Boolean(accessCodeHash),
        requiresPassword: Boolean(passwordHash),
        contestProblems: normalized,
        problemIds: normalized.map((p) => p.problemId),
      }

      let contestId: string
      if (initial) {
        contestId = initial.id
        await updateDoc(doc(db, 'contests', contestId), data)
        await setDoc(doc(db, 'contestSecrets', contestId), {
          accessCodeHash,
          passwordHash,
          updatedAt: serverTimestamp(),
        })
        onSaved(
          contestId,
          accessCodePlain
            ? { accessCode: accessCodePlain, inviteUrl: contestInviteUrl(window.location.origin, contestId, accessCodePlain) }
            : null,
          title.trim(),
        )
      } else {
        const ref = await addDoc(collection(db, 'contests'), {
          ...data,
          isDemo: false,
          createdAt: serverTimestamp(),
        })
        contestId = ref.id
        await setDoc(doc(db, 'contestSecrets', contestId), {
          accessCodeHash,
          passwordHash,
          updatedAt: serverTimestamp(),
        })
        onSaved(
          contestId,
          {
            accessCode: accessCodePlain,
            inviteUrl: contestInviteUrl(window.location.origin, contestId, accessCodePlain),
          },
          title.trim(),
        )
      }
    } catch {
      setError('Could not save the contest. Check your permissions and try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
        {isEditing ? `Edit contest — ${initial?.title}` : 'Create a contest'}
      </h2>
      <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
        All times are entered and shown in Asia/Dhaka.
      </p>

      {wasRunning && (
        <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700 dark:bg-amber-950 dark:text-amber-300">
          This contest is running. Changing the schedule or problems affects
          participants immediately — saving will ask for confirmation.
        </p>
      )}

      {/* Step indicator */}
      <ol className="mt-6 flex flex-wrap gap-2" aria-label="Wizard steps">
        {STEPS.map((label, index) => (
          <li key={label}>
            <button
              type="button"
              onClick={() => setStep(index)}
              aria-current={step === index ? 'step' : undefined}
              className={`rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${
                step === index
                  ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                  : index < step
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700'
              }`}
            >
              {index + 1}. {label}
            </button>
          </li>
        ))}
      </ol>

      <div className="mt-6">
        {step === 0 && (
          <div className="space-y-4">
            <div>
              <label htmlFor="cw-title" className={labelClass}>Contest name</label>
              <input
                id="cw-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="CodePath Weekly #13"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="cw-description" className={labelClass}>Description</label>
              <textarea
                id="cw-description"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this contest about? Who is it for?"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="cw-banner" className={labelClass}>
                Banner image URL (optional)
              </label>
              <input
                id="cw-banner"
                value={bannerUrl}
                onChange={(e) => setBannerUrl(e.target.value)}
                placeholder="https://example.com/banner.png"
                className={inputClass}
              />
              <p className={hintClass}>
                A link to an image shown at the top of the contest page. No upload
                — paste a URL to an image hosted elsewhere.
              </p>
              {isSafeHttpUrl(bannerUrl) && (
                <img
                  src={bannerUrl.trim()}
                  alt="Contest banner preview"
                  className="mt-3 max-h-40 w-full rounded-lg border border-zinc-200 object-cover dark:border-zinc-800"
                  onError={(e) => {
                    ;(e.target as HTMLImageElement).style.display = 'none'
                  }}
                />
              )}
            </div>
            <div>
              <label htmlFor="cw-scoring" className={labelClass}>Scoring</label>
              <select
                id="cw-scoring"
                value={scoringType}
                onChange={(e) => setScoringType(e.target.value as ScoringType)}
                className={inputClass}
              >
                <option value="icpc">
                  ICPC — rank by problems solved, then total penalty (20 min per wrong submission)
                </option>
                <option value="points">
                  Points — rank by total points for solved problems
                </option>
              </select>
              <p className={hintClass}>
                ICPC penalty for a solved problem is the minutes from the
                contest start to the first Accepted, plus 20 minutes per wrong
                submission before it. Changing this mid-contest re-ranks the
                standings on the next judged submission.
              </p>
            </div>
            <div>
              <label htmlFor="cw-rules" className={labelClass}>
                Contest rules (optional)
              </label>
              <textarea
                id="cw-rules"
                rows={4}
                value={rules}
                onChange={(e) => setRules(e.target.value)}
                placeholder="One rule per line. Leave empty to show the standard rules."
                className={inputClass}
              />
              <p className={hintClass}>
                Shown to participants on the contest overview page. When empty,
                the standard rules (solve in the workspace, first Accepted
                counts, ICPC scoring, individual work) are shown instead.
              </p>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="cw-start" className={labelClass}>
                  Start date and time (Asia/Dhaka)
                </label>
                <input
                  id="cw-start"
                  type="datetime-local"
                  value={startAt}
                  onChange={(e) => handleStartChange(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="cw-end" className={labelClass}>
                  End date and time (Asia/Dhaka)
                </label>
                <input
                  id="cw-end"
                  type="datetime-local"
                  value={endAt}
                  onChange={(e) => handleEndChange(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
            <div>
              <label htmlFor="cw-duration" className={labelClass}>Duration (minutes)</label>
              <input
                id="cw-duration"
                type="number"
                min={15}
                step={15}
                value={durationMinutes}
                onChange={(e) => handleDurationChange(Number(e.target.value))}
                className={inputClass}
              />
              <p className={hintClass}>
                Changing the start or the duration updates the end time; changing
                the end time updates the duration. Minimum 15 minutes.
              </p>
            </div>
            <div>
              <label htmlFor="cw-deadline" className={labelClass}>
                Registration deadline (optional, Asia/Dhaka)
              </label>
              <input
                id="cw-deadline"
                type="datetime-local"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className={inputClass}
              />
              <p className={hintClass}>
                Participants cannot join after this time. Leave empty for no
                deadline (registration stays open until the contest ends).
              </p>
            </div>
            {startDate && endDate && endDate > startDate && (
              <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                Runs {toDatetimeLocalDhaka(startDate).replace('T', ' ')} →{' '}
                {toDatetimeLocalDhaka(endDate).replace('T', ' ')} (Asia/Dhaka),{' '}
                {durationMinutes} minutes.
              </p>
            )}
          </div>
        )}

        {step === 2 && <ContestProblemPicker entries={entries} onChange={setEntries} />}

        {step === 3 && (
          <div className="space-y-5">
            <div>
              <label htmlFor="cw-visibility" className={labelClass}>Visibility</label>
              <select
                id="cw-visibility"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as ContestVisibility)}
                className={inputClass}
              >
                <option value="public">Public — listed on the contests page, anyone can join</option>
                <option value="private">Private — hidden from the public list, join by invitation link</option>
              </select>
            </div>

            <div>
              <label htmlFor="cw-password" className={labelClass}>
                Contest password (optional)
              </label>
              <input
                id="cw-password"
                type="text"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isEditing && (initial?.requiresPassword || existingPasswordHash) ? 'Leave empty to keep the current password' : 'e.g. weekly-13 (min. 4 characters)'}
                className={inputClass}
              />
              <p className={hintClass}>
                Participants must enter this password to join. Only its hash is
                stored — the password itself is never saved anywhere.
              </p>
              {isEditing && (initial?.requiresPassword || existingPasswordHash) && (
                <label className="mt-2 flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    checked={removePassword}
                    onChange={(e) => setRemovePassword(e.target.checked)}
                  />
                  Remove the current password
                </label>
              )}
            </div>

            {visibility === 'private' && (
              <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
                <label className="flex items-start gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={useAccessCode}
                    onChange={(e) => setUseAccessCode(e.target.checked)}
                  />
                  <span>
                    Generate an access code for this contest
                    <span className="block text-xs font-normal text-zinc-500 dark:text-zinc-400">
                      A random 8-character code. Participants open the invitation
                      link and enter the code to join. Only its hash is stored —
                      the code is shown to you once when the contest is saved.
                    </span>
                  </span>
                </label>
                {isEditing && (initial?.requiresAccessCode || existingCodeHash) && useAccessCode && (
                  <label className="mt-3 flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={regenerateCode}
                      onChange={(e) => setRegenerateCode(e.target.checked)}
                    />
                    Generate a new code (the old code stops working)
                  </label>
                )}
              </div>
            )}

            <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
                Registration settings
              </h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">
                Registration is open: any signed-in user can join until the
                registration deadline (if set) or until the contest ends.
                Approval-based registration (admin approves each join) is not
                implemented in this phase.
              </p>
            </div>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-6 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-3">
        {step > 0 && (
          <Button type="button" variant="outline" onClick={() => setStep(step - 1)} disabled={saving}>
            ← Back
          </Button>
        )}
        {step < STEPS.length - 1 ? (
          <Button type="button" onClick={() => setStep(step + 1)} disabled={saving}>
            Continue →
          </Button>
        ) : isEditing ? (
          <Button type="button" onClick={() => requestSave(initial?.lifecycle ?? 'published')} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        ) : (
          <>
            <Button type="button" variant="secondary" onClick={() => requestSave('draft')} disabled={saving}>
              {saving ? 'Saving…' : 'Save as draft'}
            </Button>
            <Button type="button" onClick={() => requestSave('published')} disabled={saving}>
              {saving ? 'Saving…' : 'Publish contest'}
            </Button>
          </>
        )}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>

      <ConfirmModal
        open={pendingSave !== null}
        title="Edit a running contest?"
        message="This contest is running right now. Changing its schedule or problems affects participants immediately. Are you sure you want to save these changes?"
        confirmLabel="Save changes"
        onConfirm={() => pendingSave && void doSave(pendingSave)}
        onCancel={() => setPendingSave(null)}
      />
    </div>
  )
}
