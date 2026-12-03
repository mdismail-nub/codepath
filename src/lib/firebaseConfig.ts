export interface FirebaseBundleConfig {
  apiKey?: string
  authDomain?: string
  projectId?: string
  storageBucket?: string
  messagingSenderId?: string
  appId?: string
  firestoreDatabaseId?: string
}

export interface FirebaseResolvedSettings {
  firebaseConfig: {
    apiKey: string | undefined
    authDomain: string | undefined
    projectId: string | undefined
    storageBucket: string | undefined
    messagingSenderId: string | undefined
    appId: string | undefined
  }
  /** Database ID for the Firebase Web SDK (empty string means "(default)"). */
  firestoreDatabaseId: string
  /** Database ID for Firestore REST endpoints (always "(default)" or explicit name). */
  restDatabaseId: string
  isConfigured: boolean
}

export function isUsableConfigValue(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length > 0 && !trimmed.includes('YOUR_') && trimmed !== 'remixed-project-id'
}

function cleanValue(value: unknown): string | undefined {
  return isUsableConfigValue(value) ? value.trim() : undefined
}

/**
 * Resolve Firebase config and Firestore database ID safely.
 *
 * Critical invariant: fields from firebase-applet-config.json (especially
 * its named `firestoreDatabaseId`) may ONLY be inherited when no project
 * override is supplied OR when `VITE_FIREBASE_PROJECT_ID` matches the
 * bundled project. If deployment overrides `VITE_FIREBASE_PROJECT_ID` (for
 * example `codepath-3c65b`) without `VITE_FIREBASE_DATABASE_ID`, we must
 * target that project's `(default)` database rather than inheriting the
 * bundled sandbox's named database.
 */
export function resolveFirebaseSettings(
  env: Record<string, unknown>,
  bundled: FirebaseBundleConfig,
): FirebaseResolvedSettings {
  const envProjectId = cleanValue(env.VITE_FIREBASE_PROJECT_ID)
  const bundledProjectId = cleanValue(bundled.projectId)
  const allowBundledFallback = !envProjectId || envProjectId === bundledProjectId

  const pick = (envKey: string, bundledValue: unknown): string | undefined => {
    const fromEnv = cleanValue(env[envKey])
    if (fromEnv) return fromEnv
    return allowBundledFallback ? cleanValue(bundledValue) : undefined
  }

  const firebaseConfig = {
    apiKey: pick('VITE_FIREBASE_API_KEY', bundled.apiKey),
    authDomain: pick('VITE_FIREBASE_AUTH_DOMAIN', bundled.authDomain),
    projectId: envProjectId ?? (allowBundledFallback ? bundledProjectId : undefined),
    storageBucket: pick('VITE_FIREBASE_STORAGE_BUCKET', bundled.storageBucket),
    messagingSenderId: pick('VITE_FIREBASE_MESSAGING_SENDER_ID', bundled.messagingSenderId),
    appId: pick('VITE_FIREBASE_APP_ID', bundled.appId),
  }

  const rawDatabaseId = pick('VITE_FIREBASE_DATABASE_ID', bundled.firestoreDatabaseId)
  const firestoreDatabaseId =
    rawDatabaseId && rawDatabaseId !== '(default)' ? rawDatabaseId : ''
  const restDatabaseId = firestoreDatabaseId || '(default)'

  const isConfigured = Object.values(firebaseConfig).every(
    (value) => typeof value === 'string' && value.length > 0,
  )

  return {
    firebaseConfig,
    firestoreDatabaseId,
    restDatabaseId,
    isConfigured,
  }
}
