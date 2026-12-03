import { initializeApp, type FirebaseApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore'
import firebaseAppletConfig from '../../firebase-applet-config.json'

interface AppletFirebaseConfig {
  apiKey?: string
  authDomain?: string
  projectId?: string
  storageBucket?: string
  messagingSenderId?: string
  appId?: string
  firestoreDatabaseId?: string
}

const bundled = firebaseAppletConfig as AppletFirebaseConfig

function isUsableConfigValue(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length > 0 && !trimmed.includes('YOUR_') && trimmed !== 'remixed-project-id'
}

function pickConfigValue(envValue: unknown, bundledValue: unknown): string | undefined {
  if (isUsableConfigValue(envValue)) return envValue.trim()
  if (isUsableConfigValue(bundledValue)) return bundledValue.trim()
  return undefined
}

// Prefer explicit non-placeholder VITE_FIREBASE_* env overrides when provided;
// otherwise use the provisioned config in firebase-applet-config.json.
const firebaseConfig = {
  apiKey: pickConfigValue(import.meta.env.VITE_FIREBASE_API_KEY, bundled.apiKey),
  authDomain: pickConfigValue(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN, bundled.authDomain),
  projectId: pickConfigValue(import.meta.env.VITE_FIREBASE_PROJECT_ID, bundled.projectId),
  storageBucket: pickConfigValue(
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    bundled.storageBucket,
  ),
  messagingSenderId: pickConfigValue(
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    bundled.messagingSenderId,
  ),
  appId: pickConfigValue(import.meta.env.VITE_FIREBASE_APP_ID, bundled.appId),
}

const firestoreDatabaseId =
  pickConfigValue(import.meta.env.VITE_FIREBASE_DATABASE_ID, bundled.firestoreDatabaseId) ?? ''

/** True when every required Firebase config field is present. */
export const isFirebaseConfigured = Object.values(firebaseConfig).every(
  (value) => typeof value === 'string' && value.length > 0,
)

let app: FirebaseApp | null = null
let authInstance: Auth | null = null
let dbInstance: Firestore | null = null

if (!isFirebaseConfigured) {
  console.warn(
    '[CodePath] Firebase is not configured. Copy .env.example to .env or provision Firebase. Auth and Firestore features will show a configuration notice until then.',
  )
} else {
  app = initializeApp(firebaseConfig)
  authInstance = getAuth(app)
  dbInstance = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app)

  void getDocFromServer(doc(dbInstance, 'test', 'connection')).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error(
        '[CodePath] Please check your Firebase configuration (Firestore client appears offline).',
      )
    }
  })
}

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const

export type OperationType = (typeof OperationType)[keyof typeof OperationType]

export interface FirestoreErrorInfo {
  error: string
  operationType: OperationType
  path: string | null
  authInfo: {
    userId?: string | null
    email?: string | null
    emailVerified?: boolean | null
    isAnonymous?: boolean | null
    tenantId?: string | null
    providerInfo?: Array<{
      providerId?: string | null
      email?: string | null
    }>
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const currentUser = authInstance?.currentUser ?? null
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
    operationType,
    path,
  }
  const serialized = JSON.stringify(errInfo)
  console.error('Firestore Error: ', serialized)
  const wrapped = new Error(serialized) as Error & { code?: string }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    wrapped.code = String((error as { code: unknown }).code)
  }
  throw wrapped
}

export const auth = authInstance as Auth
export const db = dbInstance as Firestore
export default app
