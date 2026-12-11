import { clientEntry, on, type Handle } from 'remix/component'

import { broadcastCartCount, broadcastLive } from '../../public/shell-islands.tsx'

export interface WishlistBoardColumn {
  id: number
  name: string
  isDefault: boolean
  items: Array<{
    id: number
    listId: number
    productSlug: string
    categorySlug: string
    subcategorySlug: string
    name: string
    priceCents: number
    imageKey: string
  }>
}

export const WishlistBoard = clientEntry(
  import.meta.url,
  function WishlistBoard(handle: Handle<{ initialColumns: WishlistBoardColumn[] }>) {
    let columns = handle.props.initialColumns.map((col) => ({
      ...col,
      items: col.items.map((i) => ({ ...i })),
    }))
    let draggedItemId: number | null = null
    let dragOverColId: number | null = null
    let dragOverItemId: number | null = null
    let newListName = ''
    let statusMsg = ''
    let mounted = false

    async function refreshBoard() {
      if (draggedItemId !== null) return
      try {
        let res = await fetch('/wishlist', { headers: { Accept: 'application/json' } })
        if (!res.ok) return
        let data = (await res.json()) as { columns: WishlistBoardColumn[] }
        columns = data.columns
        handle.update()
      } catch {
        // Ignore transient errors
      }
    }

    handle.queueTask(() => {
      if (mounted) return
      mounted = true
      window.addEventListener(
        'starmaster:live-wishlist',
        () => {
          void refreshBoard()
        },
        { signal: handle.signal },
      )
    })

    async function moveItem(itemId: number, targetListId: number, targetPosition?: number) {
      let moved: WishlistBoardColumn['items'][number] | undefined
      for (let col of columns) {
        let idx = col.items.findIndex((i) => i.id === itemId)
        if (idx >= 0) {
          moved = col.items.splice(idx, 1)[0]
          break
        }
      }
      if (!moved) return
      moved.listId = targetListId
      let target = columns.find((c) => c.id === targetListId)
      if (!target) return
      let insertAt =
        typeof targetPosition === 'number'
          ? Math.max(0, Math.min(target.items.length, targetPosition))
          : target.items.length
      target.items.splice(insertAt, 0, moved)
      statusMsg = `Moved "${moved.name}" to ${target.name}`
      handle.update()

      let body = new FormData()
      body.set('itemId', String(itemId))
      body.set('targetListId', String(targetListId))
      body.set('position', String(insertAt))
      await fetch('/wishlist/move', {
        method: 'POST',
        body,
        headers: { Accept: 'application/json' },
      })
      broadcastLive({ type: 'wishlist' })
    }

    async function removeItem(productSlug: string) {
      for (let col of columns) {
        col.items = col.items.filter((i) => i.productSlug !== productSlug)
      }
      statusMsg = 'Removed from wishlist'
      handle.update()

      let body = new FormData()
      body.set('productSlug', productSlug)
      await fetch('/wishlist/toggle', {
        method: 'POST',
        body,
        headers: { Accept: 'application/json' },
      })
      broadcastLive({ type: 'wishlist' })
    }

    async function addItemToCart(productSlug: string, name: string) {
      let res = await fetch(`/api/cart/add?productSlug=${encodeURIComponent(productSlug)}`, {
        method: 'POST',
        headers: { Accept: 'application/json' },
      })
      if (res.ok) {
        let data = (await res.json()) as { itemCount: number; subtotalCents: number }
        broadcastCartCount(data.itemCount, data.subtotalCents)
        statusMsg = `Added "${name}" to cart`
        handle.update()
      }
    }

    async function createColumn(name: string) {
      let trimmed = name.trim()
      if (!trimmed) return
      let body = new FormData()
      body.set('name', trimmed)
      let res = await fetch('/wishlist/lists', {
        method: 'POST',
        body,
        headers: { Accept: 'application/json' },
      })
      if (res.ok) {
        let data = (await res.json()) as { list: { id: number; name: string } }
        columns.push({ id: data.list.id, name: data.list.name, isDefault: false, items: [] })
        newListName = ''
        statusMsg = `Created list "${data.list.name}"`
        broadcastLive({ type: 'wishlist' })
        handle.update()
      }
    }

    async function renameColumn(listId: number, rawName: string) {
      let trimmed = rawName.trim()
      let col = columns.find((c) => c.id === listId)
      if (!col || col.isDefault || !trimmed || trimmed === col.name) return
      col.name = trimmed
      statusMsg = `Renamed list to "${trimmed}"`
      handle.update()

      let body = new FormData()
      body.set('listId', String(listId))
      body.set('name', trimmed)
      await fetch('/wishlist/lists/rename', {
        method: 'POST',
        body,
        headers: { Accept: 'application/json' },
      })
      broadcastLive({ type: 'wishlist' })
    }

    async function deleteColumn(listId: number) {
      let target = columns.find((c) => c.id === listId)
      if (!target || target.isDefault || columns.length <= 1) return

      // Mirror server behavior: move any items back into the protected Wishlist column
      let defaultCol =
        columns.find((c) => c.isDefault && c.id !== listId) ?? columns.find((c) => c.id !== listId)
      if (defaultCol && target.items.length > 0) {
        for (let item of target.items) {
          defaultCol.items.push({ ...item, listId: defaultCol.id })
        }
      }
      columns = columns.filter((c) => c.id !== listId)
      statusMsg = `Deleted "${target.name}"`
      handle.update()

      await fetch(`/wishlist/lists/${listId}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      })
      broadcastLive({ type: 'wishlist' })
    }

    return () => (
      <div>
        {statusMsg ? (
          <p class="form-msg" role="status" aria-live="polite" style={{ marginBottom: '.75rem' }}>
            {statusMsg}
          </p>
        ) : null}

        <div id="wishlist-columns-body" class="wishlist-columns">
          {columns.map((col) => (
            <section
              key={col.id}
              class={dragOverColId === col.id ? 'wishlist-col drag-over' : 'wishlist-col'}
              aria-label={col.name}
              mix={[
                on('dragover', (event) => {
                  event.preventDefault()
                  if (dragOverColId !== col.id) {
                    dragOverColId = col.id
                    handle.update()
                  }
                }),
                on('dragleave', () => {
                  if (dragOverColId === col.id) {
                    dragOverColId = null
                    handle.update()
                  }
                }),
                on('drop', (event) => {
                  event.preventDefault()
                  let targetItemId = dragOverItemId
                  dragOverColId = null
                  dragOverItemId = null
                  if (draggedItemId !== null) {
                    let id = draggedItemId
                    draggedItemId = null
                    let pos =
                      targetItemId !== null
                        ? col.items.findIndex((i) => i.id === targetItemId)
                        : col.items.length
                    void moveItem(id, col.id, pos >= 0 ? pos : col.items.length)
                  }
                }),
              ]}
            >
              <div class="wishlist-col-head">
                {col.isDefault ? (
                  <h2 class="wishlist-col-title">
                    {col.name} ({col.items.length})
                  </h2>
                ) : (
                  <input
                    type="text"
                    class="wishlist-col-input"
                    aria-label={`Rename ${col.name} list`}
                    value={col.name}
                    maxLength={80}
                    mix={[
                      on('blur', (event) => {
                        void renameColumn(col.id, (event.currentTarget as HTMLInputElement).value)
                      }),
                      on('keydown', (event) => {
                        if (event.key === 'Enter') {
                          ;(event.currentTarget as HTMLInputElement).blur()
                        }
                      }),
                    ]}
                  />
                )}
                {!col.isDefault ? (
                  <button
                    type="button"
                    class="btn-danger"
                    aria-label={`Delete ${col.name} list`}
                    title="Delete list (items move back to Wishlist)"
                    mix={on('click', () => void deleteColumn(col.id))}
                  >
                    ✕
                  </button>
                ) : null}
              </div>

              {col.items.length === 0 ? (
                <p class="muted" style={{ fontSize: '.82rem' }}>
                  Drag saved items here or save any product from its page.
                </p>
              ) : (
                col.items.map((item) => (
                  <article
                    key={item.id}
                    class={
                      dragOverItemId === item.id
                        ? 'wishlist-card drag-target-before'
                        : 'wishlist-card'
                    }
                    draggable={true}
                    mix={[
                      on('dragstart', () => {
                        draggedItemId = item.id
                      }),
                      on('dragend', () => {
                        draggedItemId = null
                        dragOverColId = null
                        dragOverItemId = null
                        handle.update()
                      }),
                      on('dragover', (event) => {
                        event.preventDefault()
                        if (draggedItemId !== null && draggedItemId !== item.id) {
                          dragOverItemId = item.id
                          dragOverColId = col.id
                          handle.update()
                        }
                      }),
                    ]}
                  >
                    <div class="wishlist-card-row">
                      <button
                        type="button"
                        class="wishlist-drag-handle"
                        aria-label={`Drag ${item.name}`}
                        title="Drag to reorder or move"
                      >
                        ⋮⋮
                      </button>
                      <img
                        src={`/img/96/${encodeURIComponent(item.imageKey)}`}
                        alt=""
                        width={72}
                        height={72}
                        decoding="async"
                      />
                      <a
                        href={`/products/${encodeURIComponent(item.categorySlug)}/${encodeURIComponent(item.subcategorySlug)}/${encodeURIComponent(item.productSlug)}`}
                        class="wishlist-card-link"
                      >
                        <div style={{ fontWeight: 650, fontSize: '.86rem' }}>{item.name}</div>
                        <div class="subcategory-meta">${(item.priceCents / 100).toFixed(2)}</div>
                      </a>
                      <button
                        type="button"
                        class="btn-danger"
                        aria-label={`Remove ${item.name}`}
                        mix={on('click', () => void removeItem(item.productSlug))}
                      >
                        ✕
                      </button>
                    </div>

                    <div class="wishlist-card-footer">
                      <button
                        type="button"
                        class="btn-outline"
                        style={{ padding: '.22rem .55rem', fontSize: '.76rem' }}
                        mix={on('click', () => void addItemToCart(item.productSlug, item.name))}
                      >
                        Add to cart
                      </button>
                      <select
                        class="wishlist-select"
                        aria-label={`Move ${item.name} to list`}
                        value={String(col.id)}
                        mix={on('change', (event) => {
                          let nextId = Number((event.currentTarget as HTMLSelectElement).value)
                          if (Number.isInteger(nextId)) void moveItem(item.id, nextId)
                        })}
                      >
                        {columns.map((target) => (
                          <option key={target.id} value={String(target.id)}>
                            {target.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </article>
                ))
              )}
            </section>
          ))}

          <section class="wishlist-col wishlist-col--add" aria-label="Add a new list">
            <div class="wishlist-col-head">
              <h2 class="wishlist-col-title">Add list</h2>
            </div>
            <form
              method="post"
              action="/wishlist/lists"
              class="auth-form"
              mix={on('submit', (event) => {
                event.preventDefault()
                let form = event.currentTarget as HTMLFormElement
                let raw = new FormData(form).get('name')?.toString() ?? newListName
                void createColumn(raw).then(() => {
                  form.reset()
                })
              })}
            >
              <div class="field">
                <label for="new-wishlist-name">List name</label>
                <input
                  id="new-wishlist-name"
                  name="name"
                  type="text"
                  placeholder="e.g. Summer BBQ"
                  maxLength={80}
                  required
                  mix={on('input', (event) => {
                    newListName = (event.currentTarget as HTMLInputElement).value
                  })}
                />
              </div>
              <button type="submit" class="btn-primary">
                Add list
              </button>
            </form>
          </section>
        </div>
      </div>
    )
  },
)
