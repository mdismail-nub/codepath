import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from './Button'

interface ErrorBoundaryState {
  hasError: boolean
  message: string
}

function extractReadableMessage(error: Error): string {
  try {
    const parsed = JSON.parse(error.message) as { error?: string; operationType?: string }
    if (typeof parsed.error === 'string' && parsed.error.length > 0) {
      if (parsed.error.toLowerCase().includes('permission')) {
        return 'You do not have permission to view or update this resource.'
      }
      return parsed.error
    }
  } catch {
    // Non-JSON error message; fall through.
  }
  return error.message || 'An unexpected error occurred.'
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: extractReadableMessage(error),
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled application error:', error, info.componentStack)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center px-4 text-center">
          <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">
            Something went wrong
          </h1>
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
            {this.state.message}
          </p>
          <Button
            className="mt-6"
            onClick={() => {
              this.setState({ hasError: false, message: '' })
              window.location.reload()
            }}
          >
            Reload page
          </Button>
        </div>
      )
    }
    return this.props.children
  }
}
