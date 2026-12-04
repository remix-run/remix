`css` fixes:

- A generated rule that the browser rejects, such as one where a stray `}` closes the class early, is reported with `console.error` instead of failing the render.
- The cached text of a client-only rule is released with the rule, so styles generated from changing values no longer accumulate in memory.
