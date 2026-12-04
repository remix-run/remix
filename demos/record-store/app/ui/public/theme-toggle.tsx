import type { Handle } from 'remix/component'
import { clientEntry, css, on } from 'remix/component'

import type { Theme } from '../../utils/context.ts'

export const ThemeToggle = clientEntry(
  import.meta.url,
  function ThemeToggle(handle: Handle<{ theme: Theme }>) {
    // The client owns the theme after hydration. Later props can come from HTML fetched before a
    // toggle, so they're ignored, as data-rmx-preserve-attrs ignores <html data-theme>.
    let theme = handle.props.theme

    return () => (
      <button
        type="button"
        class="btn btn-secondary"
        aria-pressed={theme === 'dark'}
        mix={[
          css({ marginLeft: '1rem' }),
          on('click', () => {
            theme = theme === 'dark' ? 'light' : 'dark'
            document.documentElement.dataset.theme = theme
            document.cookie = `theme=${theme}; path=/; max-age=31536000; samesite=lax`
            handle.update()
          }),
        ]}
      >
        Dark mode
      </button>
    )
  },
)
