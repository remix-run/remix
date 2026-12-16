Other fixes and improvements:

- `remix/html-template` renders `html` and `html.raw` templates faster using a character scan for escaping and fewer intermediate array allocations, with identical output.
- `remix/middleware/static` allows legitimate files and directories inside the root whose names start with `..` (such as `..foo.txt`) while continuing to block directory traversal and sibling-prefix escapes.
- `remix/middleware/csrf` handles stateful `RegExp` origin matchers using the `g` or `y` flag consistently across repeated requests.
- `remix/response/compress` quotes each supported encoding individually in `406 Not Acceptable` error responses.
- `remix/assert` fixes `expect().toThrow(Error)` and `expect().rejects.toThrow(Error)` falsely passing on non-`Error` values, and makes `expect().toHaveProperty()` fail with an `AssertionError` on primitives instead of throwing `TypeError`.
