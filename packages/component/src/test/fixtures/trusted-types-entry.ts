import { jsx, unsafeHTML } from '../../runtime/vnode.ts'

export function Island() {
  return () => jsx('p', { id: 'island', innerHTML: unsafeHTML('<em>Hydrated island</em>') })
}
