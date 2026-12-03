Use `css` as a template tag to write declarations and nested rules directly in CSS syntax. Templates accept string and number interpolations and work with server rendering, client entry props, and hydration.

```tsx
let accent = 'var(--accent)'
let linkStyle = css`
  &:hover {
    color: ${accent};
  }
`
```

`CSSMixinDescriptor` now describes both forms, so a descriptor's argument is either a style object or the CSS text of a template.
