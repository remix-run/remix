import type { Handle } from 'remix/component'

export interface BreadcrumbItem {
  label: string
  href: string
  current?: boolean
}

export function Breadcrumbs(handle: Handle<{ items: BreadcrumbItem[] }>) {
  return () => {
    let { items } = handle.props
    return (
      <nav class="breadcrumb" aria-label="Breadcrumbs">
        <ol>
          {items.map((item, idx) => (
            <li key={item.href}>
              <a
                href={item.href}
                data-rmx-prefetch="intent"
                aria-current={item.current ? 'page' : undefined}
              >
                {idx === 0 ? (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    <polyline points="9 22 9 12 15 12 15 22" />
                  </svg>
                ) : null}
                <span>{item.label}</span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
    )
  }
}
