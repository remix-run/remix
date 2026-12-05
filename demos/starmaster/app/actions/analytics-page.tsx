import type { Handle } from 'remix/component'

import { Layout } from '../ui/layout.tsx'
import type { AnalyticsSnapshot } from '../utils/telemetry.ts'
import { AnalyticsLive } from './public/analytics-live.tsx'

export function AnalyticsPage(handle: Handle<{ snapshot: AnalyticsSnapshot }>) {
  return () => (
    <Layout title="Analytics | StarMaster" showSidebar={false} includeDeferredStyles>
      <AnalyticsLive initial={handle.props.snapshot} />
    </Layout>
  )
}
