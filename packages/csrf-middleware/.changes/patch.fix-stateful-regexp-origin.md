Fix `csrf()` origin validation so stateful `RegExp` matchers using the `g` or `y` flag consistently accept valid requests across repeated calls instead of failing due to `lastIndex` mutation.
