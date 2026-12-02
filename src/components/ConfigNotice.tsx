import { isFirebaseConfigured } from '../lib/firebase'

/**
 * Shown on pages that need Firestore when no Firebase config is present.
 * The app never falls back to fake data or fake auth — it says so plainly.
 */
export function ConfigNotice() {
  if (isFirebaseConfigured) return null
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
      <p className="font-medium">Firebase is not configured yet</p>
      <p className="mt-1">
        Copy <code className="rounded bg-amber-100 px-1 dark:bg-amber-900">.env.example</code> to{' '}
        <code className="rounded bg-amber-100 px-1 dark:bg-amber-900">.env</code> and add your
        Firebase project credentials (see README), then restart the dev server. Live data, sign-up,
        and sign-in are unavailable until then.
      </p>
    </div>
  )
}
