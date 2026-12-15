Fixed `expect().toThrow(Error)` and `expect().rejects.toThrow(Error)` so throwing or rejecting with a non-`Error` value fails with an `AssertionError` instead of treating `Error` as a validator function and falsely passing.

Fixed `expect().toHaveProperty()` so checking properties on primitive values or traversing through primitive segments fails with an `AssertionError` instead of throwing a `TypeError`.
