Async `on()` handlers and `queueTask()` callbacks no longer produce unhandled promise rejections when their cancellation signal has aborted by the time a returned rejection is observed, regardless of the rejection reason. This covers work aborted when an event handler runs again, rebinds, or unmounts, when a component renders again or unmounts (including zero-parameter tasks), or when a mixin host runtime tears down. Because every component task is checked against its render signal, catch failures inside async tasks meant to survive a re-render (such as work using `handle.signal` or continuing after `await handle.update()`).

Other observed failures are reported through a new unhandled promise rejection, including failures from returned thenables. To handle a failure, catch it inside the callback or return the handled promise chain—attaching a separate `.catch()` and returning the original promise now reports its rejection:

```diff
 on('click', () => {
   let result = save()
-  result.catch(showToast)
-  return result
+  return result.catch(showToast)
 })
```
