Predicates passed to `where()`, `having()`, `join()`, `leftJoin()`, `rightJoin()`, `and()`, `or()`, and relation `where()` modifiers now require values created by the operator helpers (such as `eq()`, `and()`, `or()`, `isNull()`, and `notNull()`) from the same loaded copy of the package, and operator-created predicates are frozen. Plain objects (including copied or deserialized predicates and objects with a `type` property) are treated as column equality filters, non-plain-object `where` inputs throw `DataTableQueryError`, and `join()`/`leftJoin()`/`rightJoin()` reject non-predicate objects.

```diff
-await db.findMany(users, { where: { ...eq('status', 'active') } })
+await db.findMany(users, { where: eq('status', 'active') })
```
