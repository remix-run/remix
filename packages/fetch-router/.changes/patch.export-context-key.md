Export the `ContextKey` type

Libraries that export their own context keys can now annotate them (for example `export const Database: ContextKey<Database> = createContextKey<Database>()`) instead of hitting TypeScript's "cannot be named" error (TS2883) when emitting declarations.
