import { Link } from 'react-router-dom'

export function Footer() {
  return (
    <footer className="border-t border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid gap-8 md:grid-cols-4">
          <div>
            <p className="text-base font-semibold text-zinc-900 dark:text-white">CodePath</p>
            <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
              Practice problems, compete in contests, and grow as a programmer — one problem at a
              time.
            </p>
          </div>
          <div>
            <p className="text-sm font-semibold text-zinc-900 dark:text-white">Platform</p>
            <ul className="mt-3 space-y-2 text-sm text-zinc-500 dark:text-zinc-400">
              <li>
                <Link to="/problems" className="hover:text-zinc-900 dark:hover:text-white">
                  Problems
                </Link>
              </li>
              <li>
                <Link to="/contests" className="hover:text-zinc-900 dark:hover:text-white">
                  Contests
                </Link>
              </li>
              <li>
                <Link to="/dashboard" className="hover:text-zinc-900 dark:hover:text-white">
                  Dashboard
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <p className="text-sm font-semibold text-zinc-900 dark:text-white">Account</p>
            <ul className="mt-3 space-y-2 text-sm text-zinc-500 dark:text-zinc-400">
              <li>
                <Link to="/login" className="hover:text-zinc-900 dark:hover:text-white">
                  Log in
                </Link>
              </li>
              <li>
                <Link to="/register" className="hover:text-zinc-900 dark:hover:text-white">
                  Sign up
                </Link>
              </li>
              <li>
                <Link to="/profile" className="hover:text-zinc-900 dark:hover:text-white">
                  Profile
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <p className="text-sm font-semibold text-zinc-900 dark:text-white">About</p>
            <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
              CodePath is a competitive programming platform. Sample problems and contests shown
              on this site are demonstration content.
            </p>
          </div>
        </div>
        <div className="mt-10 flex flex-col gap-2 border-t border-zinc-200 pt-6 text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400 sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} CodePath. All rights reserved.</p>
          <p>Built with React, Firebase, and Tailwind CSS.</p>
        </div>
      </div>
    </footer>
  )
}
