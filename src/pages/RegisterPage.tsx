import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '../components/Button'
import { ConfigNotice } from '../components/ConfigNotice'
import { friendlyAuthError, useAuth } from '../contexts/AuthContext'
import { isFirebaseConfigured } from '../lib/firebase'

export function RegisterPage() {
  const { signUp, signInWithGoogle } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [googleBusy, setGoogleBusy] = useState(false)

  const rawFrom = (location.state as { from?: string } | null)?.from
  const from =
    typeof rawFrom === 'string' && rawFrom.startsWith('/') && !rawFrom.startsWith('//')
      ? rawFrom
      : '/dashboard'
  const busy = submitting || googleBusy || !isFirebaseConfigured

  const handleGoogleSignIn = async () => {
    setError(null)
    setGoogleBusy(true)
    try {
      await signInWithGoogle()
      navigate(from, { replace: true })
    } catch (err) {
      setError(friendlyAuthError(err))
    } finally {
      setGoogleBusy(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    if (displayName.trim().length < 2) {
      setError('Please enter your name.')
      return
    }
    if (displayName.trim().length > 120) {
      setError('Display name must be 120 characters or fewer.')
      return
    }
    setSubmitting(true)
    try {
      await signUp(email.trim(), password, displayName.trim())
      navigate(from, { replace: true })
    } catch (err) {
      setError(friendlyAuthError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-md flex-col px-4 py-16 sm:px-6">
      <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
        Create your account
      </h1>
      <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
        Join CodePath and start solving problems today. New accounts are participants by default.
      </p>

      <div className="mt-6">
        <ConfigNotice />
      </div>

      <div className="mt-6">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          disabled={busy}
          onClick={() => void handleGoogleSignIn()}
        >
          <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M21.35 11.1h-9.17v2.98h5.27c-.23 1.24-.92 2.29-1.97 3l3.18 2.47c1.86-1.71 2.93-4.23 2.93-7.21 0-.42-.04-.84-.24-1.24Z"
            />
            <path
              fill="currentColor"
              d="M12.18 21.5c2.65 0 4.88-.88 6.51-2.38l-3.18-2.47c-.88.59-2 .95-3.33.95-2.56 0-4.73-1.73-5.51-4.05H3.39v2.54A9.81 9.81 0 0 0 12.18 21.5Z"
            />
            <path
              fill="currentColor"
              d="M6.67 13.55a5.88 5.88 0 0 1 0-3.77V7.24H3.39a9.82 9.82 0 0 0 0 8.85l3.28-2.54Z"
            />
            <path
              fill="currentColor"
              d="M12.18 5.73c1.44 0 2.74.5 3.76 1.47l2.82-2.82C17.05 2.79 14.82 1.83 12.18 1.83a9.81 9.81 0 0 0-8.79 5.41l3.28 2.54c.78-2.32 2.95-4.05 5.51-4.05Z"
            />
          </svg>
          {googleBusy ? 'Connecting to Google…' : 'Continue with Google'}
        </Button>
      </div>

      <div className="relative my-6 flex items-center">
        <div className="flex-grow border-t border-zinc-200 dark:border-zinc-800" />
        <span className="mx-3 shrink-0 text-xs uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
          or register with email
        </span>
        <div className="flex-grow border-t border-zinc-200 dark:border-zinc-800" />
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="displayName" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Display name
          </label>
          <input
            id="displayName"
            type="text"
            autoComplete="name"
            required
            maxLength={120}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Ada Lovelace"
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white dark:focus:ring-zinc-700"
          />
        </div>
        <div>
          <label htmlFor="email" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white dark:focus:ring-zinc-700"
          />
        </div>
        <div>
          <label htmlFor="password" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 6 characters"
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white dark:focus:ring-zinc-700"
          />
        </div>
        <div>
          <label htmlFor="confirmPassword" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Confirm password
          </label>
          <input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Repeat your password"
            className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white dark:focus:ring-zinc-700"
          />
        </div>

        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}

        <Button type="submit" className="w-full" size="lg" disabled={busy}>
          {submitting ? 'Creating your account…' : 'Create account'}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
        Already have an account?{' '}
        <Link
          to="/login"
          state={location.state}
          className="font-medium text-zinc-900 underline-offset-4 hover:underline dark:text-white"
        >
          Log in
        </Link>
      </p>
    </div>
  )
}
