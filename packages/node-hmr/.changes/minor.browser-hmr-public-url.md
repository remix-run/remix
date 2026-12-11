Added the `browserHmrChannel.publicUrl` option to `run()` to set the EventSource URL or path advertised to browser HMR clients. Apps running behind an external reverse proxy can advertise a same-origin path (such as `'/hmr'`) or a mounted path prefix without overriding `channel.url` in the child process.

```ts
const runner = run('./server.ts', {
  browserHmrChannel: { port: 44101, publicUrl: '/hmr' },
})
```
