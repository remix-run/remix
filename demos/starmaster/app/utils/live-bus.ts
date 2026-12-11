export type LiveEvent =
  | { type: 'cart'; ownerKey: string; itemCount: number; subtotalCents: number }
  | { type: 'orders'; ownerKey: string; orderId: number; poNumber: string }
  | { type: 'wishlist'; ownerKey: string }

type LiveListener = (event: LiveEvent) => void

const listeners = new Map<string, Set<LiveListener>>()

export function subscribeLive(ownerKey: string, listener: LiveListener): () => void {
  let set = listeners.get(ownerKey)
  if (!set) {
    set = new Set()
    listeners.set(ownerKey, set)
  }
  set.add(listener)

  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(ownerKey)
    }
  }
}

export function publishLive(event: LiveEvent): void {
  let set = listeners.get(event.ownerKey)
  if (!set) return
  for (let listener of set) {
    listener(event)
  }
}
