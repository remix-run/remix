import type { Handle } from 'remix/component'

import { Layout } from './layout.tsx'

export function NotFoundPage(
  handle: Handle<{
    message?: string
    description?: string
  }>,
) {
  return () => {
    let {
      message = 'Page not found',
      description = 'The page you requested could not be found on StarMaster.',
    } = handle.props

    return (
      <Layout title="Not Found | StarMaster" description={description} includeDeferredStyles>
        <section class="not-found-card" aria-labelledby="main-heading">
          <div class="not-found-code" aria-hidden="true">
            404
          </div>
          <h1 id="main-heading" tabIndex={-1}>
            {message}
          </h1>
          <p class="muted">{description}</p>
          <a href="/" class="btn-primary">
            Back home
          </a>
        </section>
      </Layout>
    )
  }
}
