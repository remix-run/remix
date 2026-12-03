Fix `css()` emitting nested selector keys that do not start with `&`, `@`, `:`, `.`, or `[` (such as `h2` or `'ul:hover &'`) as invalid `[object Object]` declarations instead of nested rules.
