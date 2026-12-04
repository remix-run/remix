import type { Handle } from 'remix/component'
import { clientEntry, css, navigate, on } from 'remix/component'

export const albumSorts = ['featured', 'title', 'artist', 'price', 'year'] as const

export type AlbumSort = (typeof albumSorts)[number]

const sortLabels: Record<AlbumSort, string> = {
  featured: 'Featured',
  title: 'Title',
  artist: 'Artist',
  price: 'Price',
  year: 'Newest',
}

export const SortSelect = clientEntry(
  import.meta.url,
  function SortSelect(handle: Handle<{ value: AlbumSort; hrefs: Record<AlbumSort, string> }>) {
    // The user's choice while the catalog reloads; afterward the server's value applies.
    let pending: AlbumSort | undefined

    return () => (
      <label mix={css({ display: 'flex', alignItems: 'center', gap: '0.5rem' })}>
        Sort by
        <select
          name="sort"
          value={pending ?? handle.props.value}
          mix={[
            css({ padding: '0.25rem 0.5rem' }),
            on('change', async (event) => {
              pending = event.currentTarget.value as AlbumSort
              handle.update()
              try {
                await navigate(handle.props.hrefs[pending], {
                  target: 'catalog',
                  history: 'replace',
                })
              } finally {
                pending = undefined
                handle.update()
              }
            }),
          ]}
        >
          {albumSorts.map((value) => (
            <option value={value}>{sortLabels[value]}</option>
          ))}
        </select>
      </label>
    )
  },
)
