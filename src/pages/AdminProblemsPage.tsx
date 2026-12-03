import { collection, deleteDoc, doc, getDocs, serverTimestamp, updateDoc } from 'firebase/firestore'
import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Badge, DemoBadge } from '../components/Badge'
import { Button } from '../components/Button'
import { ConfirmModal } from '../components/ConfirmModal'
import { ProblemForm } from '../components/ProblemForm'
import { EmptyState, Spinner } from '../components/StatCard'
import { db } from '../lib/firebase'
import { fetchAllProblems, fetchHiddenTestCases } from '../lib/queries'
import type { HiddenTestCase, Problem, ProblemStatus } from '../lib/types'

const statusTone = {
  draft: 'amber',
  published: 'green',
  unpublished: 'zinc',
} as const

const difficultyTone = {
  Easy: 'green',
  Medium: 'amber',
  Hard: 'red',
} as const

export function AdminProblemsPage() {
  const [problems, setProblems] = useState<Problem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [editing, setEditing] = useState<Problem | null>(null)
  const [creating, setCreating] = useState(false)
  const [editingHidden, setEditingHidden] = useState<HiddenTestCase[]>([])
  const [loadingHidden, setLoadingHidden] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Problem | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setProblems(await fetchAllProblems())
    } catch {
      setError('Could not load problems.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const openEditor = useCallback(async (problem: Problem) => {
    setEditing(problem)
    setCreating(false)
    setLoadingHidden(true)
    try {
      setEditingHidden(await fetchHiddenTestCases(problem.id))
    } catch {
      setEditingHidden([])
    } finally {
      setLoadingHidden(false)
    }
  }, [])

  // Deep-link from a problem's admin preview banner: /admin/problems?edit=<id>
  useEffect(() => {
    const editId = searchParams.get('edit')
    if (!editId || problems.length === 0) return
    const target = problems.find((p) => p.id === editId)
    if (target) {
      void openEditor(target)
      setSearchParams({}, { replace: true })
    }
  }, [problems, searchParams, openEditor, setSearchParams])

  const closeEditor = () => {
    setEditing(null)
    setCreating(false)
    setEditingHidden([])
  }

  const handleSaved = () => {
    setMessage(editing ? `Problem “${editing.title}” updated.` : 'Problem created.')
    closeEditor()
    refresh()
  }

  const setStatus = async (problem: Problem, status: ProblemStatus) => {
    try {
      await updateDoc(doc(db, 'problems', problem.id), { status, updatedAt: serverTimestamp() })
      setMessage(`Problem ${problem.problemCode} is now ${status}.`)
      refresh()
    } catch {
      setError(`Could not change the status of ${problem.problemCode}.`)
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      // Delete the hidden test cases first, then the problem itself.
      const hidden = await getDocs(
        collection(db, 'problems', deleteTarget.id, 'hiddenTestCases'),
      )
      await Promise.all(hidden.docs.map((d) => deleteDoc(d.ref)))
      await deleteDoc(doc(db, 'problems', deleteTarget.id))
      setMessage(`Problem ${deleteTarget.problemCode} deleted.`)
      setDeleteTarget(null)
      refresh()
    } catch {
      setError(`Could not delete ${deleteTarget.problemCode}.`)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">Problems</h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Create, edit, publish, and delete problems. Drafts and unpublished problems are
            hidden from participants.
          </p>
        </div>
        {!creating && !editing && (
          <Button onClick={() => setCreating(true)}>+ New problem</Button>
        )}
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

      {(creating || editing) && (
        <div className="mt-6">
          {loadingHidden ? (
            <Spinner label="Loading test cases…" />
          ) : (
            <ProblemForm
              initial={editing}
              initialHidden={editingHidden}
              onSaved={handleSaved}
              onCancel={closeEditor}
            />
          )}
        </div>
      )}

      {loading ? (
        <Spinner label="Loading problems…" />
      ) : problems.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="No problems yet"
            description="Create your first problem to start building the library."
            action={<Button onClick={() => setCreating(true)}>+ New problem</Button>}
          />
        </div>
      ) : (
        <div className="mt-6 overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <th className="px-4 py-3 font-medium">ID</th>
                <th className="px-4 py-3 font-medium">Title</th>
                <th className="px-4 py-3 font-medium">Difficulty</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Test cases</th>
                <th className="px-4 py-3 font-medium">Submissions</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {problems.map((problem) => (
                <tr key={problem.id} className="text-zinc-700 dark:text-zinc-300">
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                    {problem.problemCode}
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-medium text-zinc-900 dark:text-white">{problem.title}</span>
                    {problem.isDemo && (
                      <span className="ml-2"><DemoBadge /></span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={difficultyTone[problem.difficulty]}>{problem.difficulty}</Badge>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={statusTone[problem.status]}>{problem.status}</Badge>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs">
                    {problem.sampleTestCaseCount} sample · {problem.hiddenTestCaseCount} hidden
                  </td>
                  <td className="px-4 py-3">{problem.totalSubmissions}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <div className="flex flex-wrap gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => openEditor(problem)}>
                        Edit
                      </Button>
                      {problem.status === 'published' ? (
                        <Button variant="secondary" size="sm" onClick={() => setStatus(problem, 'unpublished')}>
                          Unpublish
                        </Button>
                      ) : (
                        <Button variant="secondary" size="sm" onClick={() => setStatus(problem, 'published')}>
                          Publish
                        </Button>
                      )}
                      <Button variant="danger" size="sm" onClick={() => setDeleteTarget(problem)}>
                        Delete
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmModal
        open={deleteTarget !== null}
        title="Delete problem?"
        message={
          deleteTarget
            ? `“${deleteTarget.title}” (${deleteTarget.problemCode}) and its ${deleteTarget.hiddenTestCaseCount} hidden test case(s) will be permanently deleted. This cannot be undone.`
            : ''
        }
        confirmLabel="Delete problem"
        danger
        busy={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}
