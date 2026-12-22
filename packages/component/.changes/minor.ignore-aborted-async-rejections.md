Async `on()` handlers and `queueTask()` callbacks no longer log unhandled promise rejections after their signal aborts, such as when a newer event cancels a `fetch()` or a component is removed. A re-render aborts a component task's signal, so catch errors inside tasks that should outlive a render.

Rejections before the signal aborts are still reported as unhandled. If you return a promise from a handler or task, return the handled chain. Attaching a separate `.catch()` and returning the original promise now reports its rejection:

```diff
 on('click', () => {
   let result = save()
-  result.catch(showToast)
-  return result
+  return result.catch(showToast)
 })
```
