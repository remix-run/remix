Added `@remix-run/ui/autocomplete` with providers and mixins for free-text inputs with popup suggestions and consumer-owned filtering.

Use `autocomplete.Context` with `onQueryChange(query, signal)` for synchronous or async search with automatic cancellation of superseded requests, alongside `autocomplete.input()`, `autocomplete.clear()`, `autocomplete.popover()`, `autocomplete.list()`, and `autocomplete.option()`.
