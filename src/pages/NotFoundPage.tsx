import { ButtonLink } from '../components/Button'
import { PageContainer } from '../components/Layout'
import { EmptyState } from '../components/StatCard'

export function NotFoundPage() {
  return (
    <PageContainer>
      <EmptyState
        title="Page not found"
        description="The page you are looking for does not exist, or it may have moved."
        action={<ButtonLink to="/">Go to the homepage</ButtonLink>}
      />
    </PageContainer>
  )
}
