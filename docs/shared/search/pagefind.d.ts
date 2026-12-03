declare namespace JSX {
  interface IntrinsicElements {
    'pagefind-config': {
      'base-url'?: string
      'bundle-path'?: string
    }
    'pagefind-modal': {
      instance?: string
      'reset-on-close'?: boolean
      'data-rmx-key'?: string
      'data-rmx-preserve-dom'?: boolean | ''
      style?: string
      children?: import('remix/component').RemixNode
    }
    'pagefind-modal-header': { children?: import('remix/component').RemixNode }
    'pagefind-modal-body': { children?: import('remix/component').RemixNode }
    'pagefind-modal-footer': { children?: import('remix/component').RemixNode }
    'pagefind-input': { instance?: string }
    'pagefind-summary': { instance?: string }
    'pagefind-keyboard-hints': { instance?: string }
  }
}
