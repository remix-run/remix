Fix `handle.queueTask()` delivering an already-aborted `AbortSignal` to mounted tasks with `task.length === 0` (such as callbacks using rest parameters, default parameters, or variadic wrappers).
