import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth'
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  auth,
  db,
  handleFirestoreError,
  isFirebaseConfigured,
  OperationType,
} from '../lib/firebase'
import type { UserProfile } from '../lib/types'

const BOOTSTRAPPED_ADMIN_EMAIL = 'mdismailpcc0@gmail.com'

interface AuthContextValue {
  user: User | null
  profile: UserProfile | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<void>
  signInWithGoogle: () => Promise<void>
  signUp: (email: string, password: string, displayName: string) => Promise<void>
  logOut: () => Promise<void>
  refreshProfile: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

function isVerifiedBootstrappedAdmin(firebaseUser: User): boolean {
  return (
    firebaseUser.emailVerified === true &&
    firebaseUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL
  )
}

async function loadProfile(uid: string): Promise<UserProfile | null> {
  if (!db) return null
  const path = `users/${uid}`
  try {
    const snapshot = await getDoc(doc(db, 'users', uid))
    if (!snapshot.exists()) return null
    return { uid: snapshot.id, ...(snapshot.data() as Omit<UserProfile, 'uid'>) }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path)
  }
}

async function ensureUserProfile(
  firebaseUser: User,
  preferredDisplayName?: string,
): Promise<UserProfile | null> {
  if (!db) return null
  const existing = await loadProfile(firebaseUser.uid)
  const shouldBeAdmin = isVerifiedBootstrappedAdmin(firebaseUser)

  if (existing) {
    if (shouldBeAdmin && existing.role !== 'admin') {
      const path = `users/${firebaseUser.uid}`
      try {
        await updateDoc(doc(db, 'users', firebaseUser.uid), { role: 'admin' })
        return { ...existing, role: 'admin' }
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path)
      }
    }
    return existing
  }

  const email = firebaseUser.email?.trim() ?? ''
  if (!email) return null

  const fallbackName = email.split('@')[0] || 'Coder'
  const rawName = (preferredDisplayName ?? firebaseUser.displayName ?? fallbackName).trim()
  const displayName = (rawName || fallbackName).slice(0, 120)
  const role = shouldBeAdmin ? 'admin' : 'participant'
  const path = `users/${firebaseUser.uid}`

  try {
    await setDoc(doc(db, 'users', firebaseUser.uid), {
      email,
      displayName,
      role,
      bio: '',
      createdAt: serverTimestamp(),
    })
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path)
  }

  return await loadProfile(firebaseUser.uid)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(isFirebaseConfigured)

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setLoading(false)
      return
    }
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser)
      if (firebaseUser) {
        try {
          setProfile(await ensureUserProfile(firebaseUser))
        } catch (err) {
          console.error('[CodePath] Could not initialize user profile:', err)
          setProfile(null)
        }
      } else {
        setProfile(null)
      }
      setLoading(false)
    })
    return unsubscribe
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    if (!isFirebaseConfigured || !auth) throw new Error('Firebase is not configured.')
    const credential = await signInWithEmailAndPassword(auth, email, password)
    setProfile(await ensureUserProfile(credential.user))
  }, [])

  const signInWithGoogle = useCallback(async () => {
    if (!isFirebaseConfigured || !auth) throw new Error('Firebase is not configured.')
    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: 'select_account' })
    const credential = await signInWithPopup(auth, provider)
    setProfile(await ensureUserProfile(credential.user))
  }, [])

  const signUp = useCallback(
    async (email: string, password: string, displayName: string) => {
      if (!isFirebaseConfigured || !auth || !db) throw new Error('Firebase is not configured.')
      const cleanName = displayName.trim().slice(0, 120)
      const credential = await createUserWithEmailAndPassword(auth, email, password)
      await updateProfile(credential.user, { displayName: cleanName })
      await sendEmailVerification(credential.user).catch(() => undefined)
      setProfile(await ensureUserProfile(credential.user, cleanName))
    },
    [],
  )

  const refreshProfile = useCallback(async () => {
    if (!auth?.currentUser) return
    setProfile(await ensureUserProfile(auth.currentUser))
  }, [])

  const logOut = useCallback(async () => {
    if (!isFirebaseConfigured || !auth) return
    await signOut(auth)
  }, [])

  const value = useMemo(
    () => ({
      user,
      profile,
      loading,
      signIn,
      signInWithGoogle,
      signUp,
      logOut,
      refreshProfile,
    }),
    [user, profile, loading, signIn, signInWithGoogle, signUp, logOut, refreshProfile],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}

/** Maps Firebase Auth error codes to friendly messages. */
export function friendlyAuthError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    switch ((error as { code: string }).code) {
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'Incorrect email or password. Please try again.'
      case 'auth/email-already-in-use':
        return 'An account with this email already exists. Try logging in instead.'
      case 'auth/weak-password':
        return 'Password must be at least 6 characters long.'
      case 'auth/invalid-email':
        return 'Please enter a valid email address.'
      case 'auth/operation-not-allowed':
        return 'Email/password sign-in is not enabled in Firebase Authentication yet. Use Google sign-in above, or enable Email/Password in Firebase Console.'
      case 'auth/popup-closed-by-user':
      case 'auth/cancelled-popup-request':
        return 'Google sign-in was cancelled. Please try again.'
      case 'auth/popup-blocked':
        return 'Your browser blocked the sign-in popup. Please allow popups for this site and try again.'
      case 'auth/unauthorized-domain':
        return 'This domain is not authorized for Firebase Authentication yet.'
      case 'auth/too-many-requests':
        return 'Too many attempts. Please wait a few minutes and try again.'
      case 'auth/network-request-failed':
        return 'Network error. Check your connection and try again.'
      default:
        return 'Something went wrong. Please try again.'
    }
  }
  return 'Something went wrong. Please try again.'
}
