import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Layout, PageContainer } from './components/Layout'
import { RequireAdmin, RequireAuth } from './components/ProtectedRoute'
import { AuthProvider } from './contexts/AuthContext'
import { ThemeProvider } from './contexts/ThemeContext'
import { AdminContestPage } from './pages/AdminContestPage'
import { AdminDashboard } from './pages/AdminDashboard'
import { AdminProblemsPage } from './pages/AdminProblemsPage'
import { ContestDetailPage } from './pages/ContestDetailPage'
import { ContestWorkspacePage } from './pages/ContestWorkspacePage'
import { ContestsPage } from './pages/ContestsPage'
import { DashboardPage } from './pages/DashboardPage'
import { LandingPage } from './pages/LandingPage'
import { LoginPage } from './pages/LoginPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { ProblemDetailPage } from './pages/ProblemDetailPage'
import { ProblemsPage } from './pages/ProblemsPage'
import { ProfilePage } from './pages/ProfilePage'
import { RegisterPage } from './pages/RegisterPage'
import { SubmissionsPage } from './pages/SubmissionsPage'

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <BrowserRouter>
            <Layout>
              <Routes>
                <Route path="/" element={<LandingPage />} />
                <Route path="/login" element={<LoginPage />} />
                <Route path="/register" element={<RegisterPage />} />
                <Route path="/problems" element={<ProblemsPage />} />
                <Route path="/problems/:id" element={<ProblemDetailPage />} />
                <Route path="/contests" element={<ContestsPage />} />
                <Route path="/contests/:id" element={<ContestDetailPage />} />
                <Route
                  path="/contests/:id/workspace"
                  element={
                    <RequireAuth>
                      <ContestWorkspacePage />
                    </RequireAuth>
                  }
                />
                <Route
                  path="/dashboard"
                  element={
                    <RequireAuth>
                      <DashboardPage />
                    </RequireAuth>
                  }
                />
                <Route
                  path="/profile"
                  element={
                    <RequireAuth>
                      <ProfilePage />
                    </RequireAuth>
                  }
                />
                <Route
                  path="/submissions"
                  element={
                    <RequireAuth>
                      <SubmissionsPage />
                    </RequireAuth>
                  }
                />
                <Route
                  path="/admin"
                  element={
                    <RequireAdmin>
                      <AdminDashboard />
                    </RequireAdmin>
                  }
                />
                <Route
                  path="/admin/contests/:id"
                  element={
                    <RequireAdmin>
                      <AdminContestPage />
                    </RequireAdmin>
                  }
                />
                <Route
                  path="/admin/problems"
                  element={
                    <RequireAdmin>
                      <PageContainer>
                        <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
                          Manage problems
                        </h1>
                        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                          Create, edit, publish, and delete problems.
                        </p>
                        <div className="mt-6">
                          <AdminProblemsPage />
                        </div>
                      </PageContainer>
                    </RequireAdmin>
                  }
                />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </Layout>
          </BrowserRouter>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  )
}
