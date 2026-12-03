export type OnChange = () => void

const onChangeKey = Symbol('onChange')

export interface HeaderValue {
  toString(): string
}

interface ObservableHeaderValue extends HeaderValue {
  [onChangeKey]?(onChange: OnChange | undefined): void
}

export function attachHeaderObserver<value extends HeaderValue>(
  prototype: value,
  attach: (instance: value, onChange: OnChange | undefined) => void,
): void {
  Object.defineProperty(prototype, onChangeKey, {
    value(this: value, onChange: OnChange | undefined) {
      attach(this, onChange)
    },
  })
}

export function observeHeaderValue<value extends HeaderValue>(
  value: value,
  onChange: OnChange | undefined,
): value {
  ;(value as ObservableHeaderValue)[onChangeKey]?.(onChange)
  return value
}
