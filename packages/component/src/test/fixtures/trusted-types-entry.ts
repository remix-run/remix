import { jsx } from '../../runtime/core/vnode.ts'
import { unsafeHTML } from '../../runtime/unsafe-html.ts'

export function Island() {
  return () => jsx('p', { id: 'island', innerHTML: unsafeHTML('<em>Hydrated island</em>') })
}
