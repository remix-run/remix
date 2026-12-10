Fix client-side navigation interception edge cases in `run()` and `navigate()`:

- Completed navigations now keep a non-aborted `AbortSignal` on their `rmx:navigation` `event.finished` promise even when a follow-up navigation starts immediately from `navigatesuccess` or `window.navigation.navigate().finished`.
- Server redirects whose destination differs only by `#hash` (for example `/target` → `/target#section`) are no longer bypassed by same-document hash-change handling, preserve fragment scrolling under default scroll behavior while honoring `resetScroll: 'manual'`, and resolve `rmx:navigation` `event.finished` with an aborted signal without unhandled `committed` rejections when the follow-up redirect navigation is prevented or aborted.
- `defaultPrevented` navigate events and `downloadRequest` link clicks now return immediately before aborting active `FrameCommit` animations, updating scroll snapshots, or calling `event.intercept()`.
- `navigate()`, legacy `data-rmx-history="replace"` replay (on engines without precommit redirect support), and failed `event.intercept()` calls no longer leak unhandled `committed` rejections or corrupt active navigation state.
