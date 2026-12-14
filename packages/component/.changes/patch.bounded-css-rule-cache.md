`css()` now bounds cached generated rules in the browser and reuses them across server renders, instead of retaining client rules forever and regenerating every rule on each server request.

- Dynamic `css()` styles in the browser (such as interpolated values during a drag) stay bounded in memory (up to 2,000 recently used rules under 4 KB each) instead of growing without bound for the life of the page, while recently used and toggled styles remain cached.
- Server rendering with `renderToString()` and `renderToStream()` reuses generated `css()` rules across requests within a module instance—and skips serialization on repeat hits for deeply frozen style objects—while continuing to emit every `<style>` tag a render needs and reflecting unfrozen or shallowly frozen style objects mutated in place.
- Fix `css()` missing updates in the browser when a nested rule object inside a shallowly frozen style object is mutated in place.
