---
title: Auth, Sessions, and Security
description: How Remix stores per-browser state, resolves identity, protects routes, and defends browser request boundaries.
---

This guide covers how Remix keeps state across requests, signs users in, protects routes, and defends against cross-origin attacks. Cookies, sessions, authentication, and origin checks are separate layers, so you can use signed cookies and sessions on their own or compose them with credentials login, OAuth and OIDC, CSRF protection, and CORS.

## Parse and sign cookies

Use [`remix/cookie`](../src/cookie/README.md) directly for a browser-controlled preference or one small signed value, such as a theme choice or dismissal banner. Use [`remix/session`](../src/session/README.md) when state needs server-managed lifecycle, one-request flash messages, ID rotation, or more space than a browser cookie allows.

`createCookie()` builds an async parser for incoming `Cookie` headers and an async serializer for outgoing [`Set-Cookie` headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie):

```ts
import { createCookie } from "remix/cookie";

const themeCookie = createCookie("theme", { path: "/", sameSite: "lax" });

// inside an action:
let theme = (await themeCookie.parse(context.headers.get("Cookie"))) ?? "system";
return new Response(null, {
  headers: { "Set-Cookie": await themeCookie.serialize("dark") },
});
```

Passing `secrets` signs every non-empty cookie value with HMAC-SHA256 so the server rejects tampered cookies. Put the newest secret first when rotating keys. `parse()` checks each secret in order so existing browser cookies keep working, while `serialize()` always signs new cookies with the first secret. Remove the old secret once cookies signed with it have expired.

```ts filename=app/middleware/session.ts
import { createCookie } from "remix/cookie";
import { createFsSessionStorage } from "remix/session-storage/fs";

let sessionSecrets = (process.env.SESSION_SECRETS ?? "")
  .split(",")
  .map((secret) => secret.trim())
  .filter(Boolean);

if (sessionSecrets.length === 0) {
  throw new Error("SESSION_SECRETS must include at least one signing secret");
}

export const sessionCookie = createCookie("__session", {
  secrets: sessionSecrets,
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  maxAge: 60 * 60 * 24 * 30,
});

export const sessionStorage = createFsSessionStorage("./tmp/sessions");
```

> [!WARNING]
> Signing prevents tampering, not reading. Cookie values are base64-encoded UTF-8 by default, so anyone with access to the browser or cookie header can decode the payload. Never store secrets or sensitive fields in a client-side cookie.

Set cookie attributes deliberately:

- `httpOnly: true` hides the cookie from [`document.cookie`](https://developer.mozilla.org/en-US/docs/Web/API/Document/cookie) so browser scripts cannot read it.
- `sameSite: "lax"` allows the cookie on top-level navigations with safe HTTP methods (such as OAuth `GET` callbacks) while blocking it on cross-site `POST` forms and subrequests.
- `secure: true` restricts the cookie to HTTPS. Leave it unset on a session cookie if you want [`session()`](../src/session-middleware/README.md) to enable `Secure` automatically on `https:` requests while still working on `http://localhost`.

## Store sessions with middleware

[`session()`](../src/session-middleware/README.md) from `remix/middleware/session` reads the session cookie on each request, attaches the session to `context.session` (and `context.get(Session)`), and saves changes back to storage and `Set-Cookie` on the response. If a reverse proxy terminates HTTPS in front of your app, set `secure: true` on the cookie explicitly or configure your server to expose the `https:` origin.

`session()` throws during router setup if `sessionCookie` is not signed. It also enforces `maxAge` and `expires` on the server by storing an expiration timestamp inside the signed cookie payload and checking it before loading from storage. `maxAge` takes precedence over `expires` and resets whenever a session write emits a new cookie, while read-only requests do not extend it. Adding `maxAge` or `expires` to an existing cookie starts fresh sessions for cookies issued without expiration metadata.

Choose a storage backend based on session size, revocation needs, and whether multiple server processes share traffic:

| Backend                                                            | Import                           | Where data lives     | Trade-offs                                                                                            |
| ------------------------------------------------------------------ | -------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------- |
| [`createCookieSessionStorage()`](../src/session/README.md)     | `remix/session-storage/cookie`   | Signed cookie itself | No external store, but shares the ~4 KB browser cookie budget and cannot revoke old cookies on logout |
| [`createFsSessionStorage()`](../src/session/README.md)             | `remix/session-storage/fs`       | Local directory      | Good for single-server deploys or local dev with larger sessions and server-side revocation           |
| [`createMemorySessionStorage()`](../src/session/README.md)     | `remix/session-storage/memory`   | Process memory       | Useful for tests and ephemeral local runs, lost on restart and not shared across replicas             |
| [`createRedisSessionStorage()`](../src/session-storage-redis/README.md)       | `remix/session-storage/redis`    | Redis                | Shared across multiple instances with built-in `ttl` expiration                                       |
| [`createMemcacheSessionStorage()`](../src/session-storage-memcache/README.md) | `remix/session-storage/memcache` | Memcache (Node)      | Shared across Node instances with `ttlSeconds` expiration                                             |

Cookie lifetime checks stop the server from accepting expired cookies, but they do not delete abandoned rows from external stores. Configure `ttl` on Redis, `ttlSeconds` on Memcache, or a cleanup job for filesystem storage.

## Manage session values, flash data, and lifecycle {#flash-messages}

Actions read and update `context.session` with `get()`, `set()`, `unset()`, `flash()`, `regenerateId()`, and `destroy()` from [`remix/session`](../src/session/README.md).

Use `flash()` for one-time values that should only be read on the next request, such as showing a confirmation banner after a redirect:

```ts filename=app/actions/albums/edit/controller.tsx
// inside an update action after saving the album:
context.session.flash("notice", "Album saved.");
return redirect(routes.albums.show.href({ albumId: album.id }));
```

```tsx filename=app/actions/albums/show/controller.tsx
// inside the destination action:
let notice = context.session.get("notice");

return context.render(
  <Document title={album.title}>
    {typeof notice === "string" ? <p role="status">{notice}</p> : null}
    <AlbumDetails album={album} />
  </Document>,
);
```

A flashed value is not returned by `get()` on the request that sets it. It becomes readable on the next request that runs `session()` and is removed when that response saves the session. Note that any intermediate request hitting `session()`, such as a frame fetch or link prefetch, will also consume the flash.

Two lifecycle methods handle login and logout transitions:

- `session.regenerateId(true)` issues a new session ID and deletes the old storage record when saved. Call it after login or privilege changes to prevent session fixation, where an attacker plants a known session ID before the user signs in. Passing `false` (the default) leaves the old record in storage until backend cleanup removes it. With `createCookieSessionStorage()`, old cookies cannot be deleted server-side and stay valid until they expire.
- `session.destroy()` clears all session data from storage and writes an empty cookie value on the response so the next request starts a fresh session. Use `destroy()` on logout when you want a clean slate, and do not call `flash()` after `destroy()` on the same request. If you want to sign a user out while keeping non-auth state such as a guest shopping cart, clear your auth key with `session.unset(...)` and call `session.regenerateId(true)` instead.

## Resolve request identity with auth() {#request-auth-schemes}

Remix splits authentication across two packages:

- [`remix/auth`](../src/auth/README.md) runs login protocols (credentials verification, OAuth, and OpenID Connect) and rotates the session with `completeAuth()`.
- [`remix/middleware/auth`](../src/auth-middleware/README.md) resolves each incoming request into `context.auth` and enforces access with `requireAuth()`.

When a user signs in (shown in [Sign in with credentials](#sign-in-with-credentials) and [Sign in with OAuth and OIDC](#sign-in-with-oauth-and-oidc)), your login action writes an app-owned record such as `{ userId }` to `session.set("auth", ...)`. On every subsequent request, `auth({ schemes })` turns that session record back into the current user:

```ts filename=app/middleware/auth.ts
import { auth, createSessionAuthScheme } from "remix/middleware/auth";

import { users, type User } from "../data/tables.ts";
import { databaseContext } from "./database.ts";

interface AuthSession {
  userId: string;
}

export function loadAuth() {
  return auth({
    schemes: [
      createSessionAuthScheme<User, AuthSession>({
        read(session) {
          let record = session.get("auth");
          if (
            typeof record !== "object" ||
            record == null ||
            !("userId" in record) ||
            typeof record.userId !== "string"
          ) {
            return null;
          }
          return { userId: record.userId };
        },
        async verify(record, context) {
          let db = context.get(databaseContext);
          if (db == null) {
            throw new Error("Expected loadDatabase() middleware before loadAuth()");
          }
          return (await db.find(users, record.userId)) ?? null;
        },
        invalidate(session) {
          session.unset("auth");
        },
      }),
    ],
  });
}
```

If `verify()` returns `null` (for example, because the user was deleted), `invalidate()` clears the stale `"auth"` entry from the session automatically.

Mount [`session()`](../src/session-middleware/README.md) and your database middleware before `loadAuth()` in `app/router.ts`. Augment `RouterTypes` as covered in [typed request context](/request-handling/#typed-request-context) so actions can read `context.session`, `context.db`, and `context.auth` with full types:

```ts filename=app/router.ts
import { createRouter, type RouterContext } from "remix/router";
import { formData } from "remix/middleware/form-data";
import { render } from "remix/middleware/render";
import { session } from "remix/middleware/session";

import { loadAuth } from "./middleware/auth.ts";
import { loadDatabase } from "./middleware/database.ts";
import { sessionCookie, sessionStorage } from "./middleware/session.ts";

export const router = createRouter({
  middleware: [
    session(sessionCookie, sessionStorage),
    formData(),
    loadDatabase(),
    loadAuth(),
    render(),
  ],
});

type AppContext = RouterContext<typeof router>;

declare module "remix" {
  interface RouterTypes {
    context: AppContext;
  }
}
```

Public routes can inspect `context.auth` directly without requiring login:

```ts
// inside a public action:
let currentUser = context.auth.ok ? context.auth.identity : null;
```

For API clients that authenticate without cookies, add [`createBearerTokenAuthScheme()`](../src/auth-middleware/README.md) (reads `Authorization: Bearer <token>`) or `createAPIAuthScheme()` (reads `X-Api-Key` by default) to the `schemes` array. `auth()` tries schemes in order until one succeeds or returns a failure, and marks the request anonymous (`{ ok: false }`) if none apply. Place the scheme you want to take precedence first, because a failure from an earlier scheme stops the chain.

## Protect routes with requireAuth()

Add [`requireAuth()`](../src/auth-middleware/README.md) as controller or action middleware on routes that require a signed-in user. It throws if `auth()` did not run earlier in the pipeline. With [typed request context](/request-handling/#typed-request-context), `requireAuth<User>()` narrows `context.auth` to `{ ok: true, identity: User, method: string }` so actions read `context.auth.identity` directly.

By default, `requireAuth()` returns `401 Unauthorized` and forwards any [`WWW-Authenticate`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/WWW-Authenticate) challenge returned by a failed scheme. Pass `onFailure` to handle browser navigations, named frames, and API routes differently:

```ts filename=app/middleware/auth.ts
// excerpt from app/middleware/auth.ts
import { requireAuth as requireAuthenticated } from "remix/middleware/auth";
import { redirect } from "remix/response/redirect";

import type { User } from "../data/tables.ts";
import { routes } from "../routes.ts";

export function requireAuth() {
  return requireAuthenticated<User>({
    onFailure(context) {
      // Return a fragment for named <Frame> requests; top-level navigations redirect below.
      if (context.request.headers.get("X-Remix-Target") != null) {
        return new Response("<p>Sign in to continue.</p>", {
          status: 401,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }

      if (context.url.pathname.startsWith("/api/")) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }

      let searchParams =
        context.method === "GET"
          ? { returnTo: context.url.pathname + context.url.search }
          : undefined;

      return redirect(routes.auth.login.index.href(undefined, { searchParams }));
    },
  });
}
```

Checking `X-Remix-Target` targets named `<Frame>` requests rather than top-level browser navigations (which send `X-Remix-Frame: true` without `X-Remix-Target`), so clicking a link to a protected page still redirects to `/login`. Only attach `returnTo` on `GET` requests so login does not redirect the browser back to a `POST`-only URL.

> [!WARNING]
> Middleware attached to a parent controller does not automatically apply to child controllers mapped onto nested route maps. Attach `requireAuth()` on each protected controller or action directly. See [mapping controllers](/routing-and-controllers/#mapping-controllers).

### Authorize each resource {#authorization-checks}

`requireAuth()` confirms who made the request, not whether that user may read or modify a specific record. Check ownership, role, or tenant rules inside the action or a route-specific middleware before mutating data:

```ts filename=app/actions/albums/edit/controller.tsx
// inside the update action of routes.albums.edit (with middleware: [requireAuth()]):
let user = context.auth.identity;
let album = await context.db.find(albums, context.params.albumId);

if (album == null) {
  return new Response("Album not found", { status: 404 });
}

if (album.ownerId !== user.id && user.role !== "admin") {
  return new Response("Forbidden", { status: 403 });
}

// validate input, update the album, and redirect:
return redirect(routes.albums.show.href({ albumId: album.id }));
```

## Sign in with credentials

Define auth routes in `app/routes.ts` using `form()` for login and `post()` for logout:

```ts filename=app/routes.ts
import { form, get, post, route } from "remix/routes";

export const routes = route({
  home: "/",
  albums: {
    index: "/albums",
    show: "/albums/:albumId",
    edit: form("/albums/:albumId/edit"),
  },
  auth: {
    login: form("/login"),
    logout: post("/logout"),
    google: {
      login: get("/login/google"),
      callback: get("/auth/google/callback"),
    },
  },
});
```

Create a credentials provider once at module scope with [`createCredentialsAuthProvider()`](../src/auth/README.md). Use [`remix/data-schema`](../src/data-schema/README.md) to read submitted form fields, and verify the password in `verify()` against a salted hash (such as Node's `crypto.scrypt` or Argon2) rather than storing plaintext passwords:

```ts filename=app/middleware/auth.ts
// excerpt from app/middleware/auth.ts
import { createCredentialsAuthProvider } from "remix/auth";
import * as s from "remix/data-schema";
import * as f from "remix/data-schema/form-data";

import { users } from "../data/tables.ts";
import { verifyPassword } from "../utils/password-hash.ts";
import { databaseContext } from "./database.ts";

const loginSchema = f.object({
  email: f.field(s.defaulted(s.string(), "")),
  password: f.field(s.defaulted(s.string(), "")),
});

export const passwordProvider = createCredentialsAuthProvider({
  parse(context) {
    let formData = context.get(FormData);
    if (formData == null) {
      throw new Error("Expected formData() middleware before verifyCredentials()");
    }

    let result = s.parseSafe(loginSchema, formData);
    if (!result.success) {
      return { email: "", password: "" };
    }

    return {
      email: result.value.email.trim().toLowerCase(),
      password: result.value.password,
    };
  },
  async verify({ email, password }, context) {
    let db = context.get(databaseContext);
    if (db == null) {
      throw new Error("Expected loadDatabase() middleware before verifyCredentials()");
    }

    if (email === "" || password === "") {
      return null;
    }

    let user = await db.findOne(users, { where: { email } });
    if (user == null || !(await verifyPassword(password, user.passwordHash))) {
      return null;
    }

    return user;
  },
});
```

Map `routes.auth.login` to a controller that renders the login form on `GET` and verifies credentials on `POST`. Validate `returnTo` by parsing it against the current origin so backslash or protocol-relative tricks like `/\evil.example` cannot cause an open redirect:

```tsx filename=app/actions/auth/login/controller.tsx
import { completeAuth, verifyCredentials } from "remix/auth";
import { createController } from "remix/router";
import { redirect } from "remix/response/redirect";

import { passwordProvider } from "../../../middleware/auth.ts";
import { routes } from "../../../routes.ts";
import { Document } from "../../document.tsx";

function getSafeReturnTo(value: string | null, origin: string): string | undefined {
  if (value == null || !value.startsWith("/")) {
    return undefined;
  }

  try {
    let parsed = new URL(value, origin);
    if (parsed.origin !== origin || parsed.pathname.startsWith("//")) {
      return undefined;
    }
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return undefined;
  }
}

export default createController(routes.auth.login, {
  actions: {
    index(context) {
      let error = context.session.get("error");
      let returnTo = getSafeReturnTo(context.url.searchParams.get("returnTo"), context.url.origin);
      let action = routes.auth.login.action.href(undefined, {
        searchParams: returnTo ? { returnTo } : undefined,
      });

      return context.render(
        <Document title="Sign in">
          {typeof error === "string" ? <p role="alert">{error}</p> : null}
          <form method="POST" action={action}>
            <input type="email" name="email" required />
            <input type="password" name="password" required />
            <button type="submit">Sign in</button>
          </form>
        </Document>,
      );
    },

    async action(context) {
      let returnTo = getSafeReturnTo(context.url.searchParams.get("returnTo"), context.url.origin);
      let user = await verifyCredentials(passwordProvider, context);

      if (user == null) {
        context.session.flash("error", "Invalid email or password.");
        return redirect(
          routes.auth.login.index.href(undefined, {
            searchParams: returnTo ? { returnTo } : undefined,
          }),
        );
      }

      let session = completeAuth(context);
      session.set("auth", { userId: user.id });

      return redirect(returnTo ?? routes.albums.index.href());
    },
  },
});
```

Handle logout on a `POST` route so links and prefetches cannot sign users out:

```ts filename=app/actions/auth/controller.ts
import { createController } from "remix/router";
import { redirect } from "remix/response/redirect";

import { routes } from "../../routes.ts";

export default createController(routes.auth, {
  actions: {
    logout({ session }) {
      session.unset("auth");
      session.regenerateId(true);
      return redirect(routes.home.href());
    },
  },
});
```

## Sign in with OAuth and OIDC

[`remix/auth`](../src/auth/README.md) ships built-in providers for Google, Microsoft, Okta, Auth0, GitHub, Facebook, and X, plus `createOIDCAuthProvider()` for any [OpenID Connect (OIDC)](https://openid.net/specs/openid-connect-core-1_0.html) issuer and `createOAuthProvider()` for custom [OAuth 2.0](https://oauth.net/2/) protocols.

Validate the provider's environment variables and construct it once at module scope so missing configuration fails at startup and the callback URL stays fixed:

```ts filename=app/utils/external-auth.ts
import { createGoogleAuthProvider } from "remix/auth";

import { routes } from "../routes.ts";

function requireEnv(name: string): string {
  let value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const googleProvider = createGoogleAuthProvider({
  clientId: requireEnv("GOOGLE_CLIENT_ID"),
  clientSecret: requireEnv("GOOGLE_CLIENT_SECRET"),
  redirectUri: new URL(routes.auth.google.callback.href(), requireEnv("APP_ORIGIN")),
});
```

Pair two routes for each provider, a `login` route calling `startExternalAuth()` and a `callback` route calling `finishExternalAuth()` inside a `try`/`catch` so denied consent or invalid state turns into a controlled redirect rather than a `500`:

```ts filename=app/actions/auth/google/controller.ts
import { completeAuth, finishExternalAuth, startExternalAuth } from "remix/auth";
import { createController } from "remix/router";
import { redirect } from "remix/response/redirect";

import { upsertExternalUser } from "../../../data/users.ts";
import { routes } from "../../../routes.ts";
import { googleProvider } from "../../../utils/external-auth.ts";

export default createController(routes.auth.google, {
  actions: {
    login(context) {
      return startExternalAuth(googleProvider, context, {
        returnTo: context.url.searchParams.get("returnTo"),
      });
    },

    async callback(context) {
      try {
        let { result, returnTo } = await finishExternalAuth(googleProvider, context);
        let user = await upsertExternalUser(context.db, result.account, result.profile);

        let session = completeAuth(context);
        session.set("auth", { userId: user.id });

        return redirect(returnTo ?? routes.albums.index.href());
      } catch {
        context.session.flash("error", "Could not complete Google sign-in.");
        return redirect(routes.auth.login.index.href());
      }
    },
  },
});
```

`startExternalAuth()` stores the OAuth state, [PKCE](https://datatracker.ietf.org/doc/html/rfc7636) verifier (which binds the authorization code exchange to this browser session), and validated `returnTo` path in the session before redirecting. `finishExternalAuth()` checks the callback, clears the stored transaction, and discards any off-origin or `//` `returnTo` target.

Key linked external accounts on `(result.account.provider, result.account.providerAccountId)` rather than email alone, because email addresses can change or remain unverified. If your app calls the provider's API later, request offline access in provider options (for example `authorizationParams: { access_type: "offline" }` for Google), store `result.tokens` server-side, call `refreshExternalAuth(provider, tokens)` when expired, and persist the refreshed token bundle. See the [`remix/auth` API overview](../src/auth/README.md) for all built-in and custom providers.

## Defend against CSRF {#csrf-protection}

[Cross-site request forgery (CSRF)](https://developer.mozilla.org/en-US/docs/Glossary/CSRF) tricks a user's browser into sending an authenticated state-changing request from another origin. Even with `SameSite=Lax` cookies (which block cross-site `POST` forms from unrelated domains), requests from sibling subdomains are still same-site, and deployments using `SameSite=None` cookies remain exposed.

Remix provides two middlewares for CSRF defense, both guarding unsafe methods (by default anything other than `GET`, `HEAD`, and `OPTIONS`) and returning `403` when a check fails. Use `cop()` on its own for modern browser apps, use `csrf()` when you want session-backed synchronizer tokens, or layer `cop()` in front of `csrf()` to reject cross-origin browser requests before loading session storage:

| Middleware                        | Import                  | How it verifies unsafe requests                                                                                                                                                                                                                           | Trade-offs                                                                                            |
| --------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [`cop()`](../src/cop-middleware/README.md)   | `remix/middleware/cop`  | Cross-origin protection that checks [`Sec-Fetch-Site`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Sec-Fetch-Site) first and falls back to [`Origin`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin) | Zero session state and no hidden form tokens, allows requests when both headers are absent            |
| [`csrf()`](../src/csrf-middleware/README.md) | `remix/middleware/csrf` | Validates a session-stored random synchronizer token and checks `Origin` (falling back to [`Referer`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Referer))                                                                       | Works without browser Fetch Metadata headers, requires `session()` and sending the token on mutations |

Both middlewares inspect the request's **original** HTTP method, so [`methodOverride()`](../src/method-override-middleware/README.md) cannot hide a `POST` request by rewriting `context.method` to `GET`.

For modern browser apps, `cop()` is the simplest default. Pass `trustedOrigins` for known sibling origins and reserve `insecureBypassPatterns` for narrow endpoints like third-party webhooks that verify their own signatures:

```ts filename=app/router.ts
// excerpt from app/router.ts
import { createRouter } from "remix/router";
import { cop } from "remix/middleware/cop";

export const router = createRouter({
  middleware: [
    cop({
      trustedOrigins: ["https://admin.example.com"],
      insecureBypassPatterns: ["POST /webhooks/{provider}"],
    }),
  ],
});
```

When you want synchronizer tokens for older browsers, mixed clients, or defense in depth, mount [`session()`](../src/session-middleware/README.md) before `csrf()`, and mount [`formData()`](../src/form-data-middleware/README.md) before `csrf()` whenever tokens are submitted in HTML form fields. You can also place `cop()` first to reject cross-origin browser requests before loading session storage:

```ts filename=app/router.ts
// excerpt from app/router.ts
import { createRouter } from "remix/router";
import { cop } from "remix/middleware/cop";
import { csrf } from "remix/middleware/csrf";
import { formData } from "remix/middleware/form-data";
import { session } from "remix/middleware/session";

import { sessionCookie, sessionStorage } from "./middleware/session.ts";

export const router = createRouter({
  middleware: [cop(), session(sessionCookie, sessionStorage), formData(), csrf()],
});
```

Include [`getCsrfToken(context)`](../src/csrf-middleware/README.md) in HTML forms as a hidden `_csrf` input (including login and logout forms when `csrf()` runs on them), or send it in an `X-Csrf-Token` header on [`fetch()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch) calls:

```tsx filename=app/actions/albums/edit/controller.tsx
import { getCsrfToken } from "remix/middleware/csrf";

// inside the edit form GET action:
let csrfToken = getCsrfToken(context);

return context.render(
  <Document title={`Edit ${album.title}`}>
    <form method="POST" action={routes.albums.edit.action.href({ albumId: album.id })}>
      <input type="hidden" name="_csrf" value={csrfToken} />
      <input name="title" defaultValue={album.title} />
      <button type="submit">Save</button>
    </form>
  </Document>,
);
```

By default, `csrf()` allows an unsafe request with a valid token when both `Origin` and `Referer` are missing. Pass `allowMissingOrigin: false` if your deployment requires provenance headers on every unsafe request. If your app also serves stateless bearer-token or API-key routes, mount `csrf()` only on session-backed browser routes so non-cookie API clients are not rejected with `403`.

## Configure CORS for cross-origin APIs

[Cross-Origin Resource Sharing (CORS)](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS) tells browsers which other origins may read responses from your endpoints. Add [`cors()`](../src/cors-middleware/README.md) as router-level middleware so `OPTIONS` preflight requests are handled before route matching (mounting it only on a controller would return `405` on preflights because no `OPTIONS` leaf matches):

```ts filename=app/router.ts
// excerpt from app/router.ts
import { createRouter } from "remix/router";
import { cors } from "remix/middleware/cors";

export const router = createRouter({
  middleware: [
    cors({
      origin(origin, context) {
        if (!context.url.pathname.startsWith("/api/")) {
          return false;
        }
        return ["https://store.example.com", "https://admin.example.com"].includes(origin);
      },
      credentials: true,
      allowedHeaders: ["Authorization", "Content-Type", "X-Csrf-Token"],
      exposedHeaders: ["X-Request-Id"],
      maxAge: 600,
    }),
  ],
});
```

`cors()` answers allowed `OPTIONS` preflight requests (those carrying `Access-Control-Request-Method`) with `204` and rejects disallowed origins with `403` by default. Ordinary `OPTIONS` requests without `Access-Control-Request-Method` pass through to the router.

When `origin` is omitted it defaults to `"*"`, which browsers reject on credentialed requests (`credentials: true`). Passing an explicit `origin: "*"` with `credentials: true` reflects the request origin with `Vary: Origin`, so always configure an explicit origin allowlist when credentials are enabled.

If you combine `cors()` with `cop()` or `csrf()`, place `cors()` before them so preflights succeed, and list any cross-origin frontend that performs writes in `cop({ trustedOrigins })` (or `csrf({ origin })`) as well.

CORS headers are enforced by browsers, not by your server. They do not authenticate callers, authorize data access, or stop non-browser clients like `curl` from calling your endpoints.

## Protect browser trust boundaries

Remix treats the initial HTML document and any HTML returned by a [`<Frame>`](/streaming-ui-with-frames/) resolver as trusted application content. That HTML can mount client entry modules, add import maps, inject styles, and render nested frames.

The default frame resolver only fetches URLs on the document's own origin, and Remix does not sanitize the HTML it receives. User-generated content served from the same origin is still untrusted:

- Render user text as normal JSX children or attributes so Remix escapes HTML syntax automatically, and validate user-supplied URLs before placing them in `href` or `src` attributes so `javascript:` URLs cannot run.
- Sanitize raw HTML with a dedicated HTML sanitizer (such as DOMPurify or `sanitize-html`, which strips everything except allowed tags and attributes) before passing it to [`unsafeHTML()`](/rendering-ui/#raw-html-with-unsafehtml).
- Keep browser-reachable source inside your configured `allowFiles` glob patterns so server-only code and secrets are never exposed through the asset server, as covered in [configuring what the browser can reach](../src/assets/README.md#control-what-the-browser-can-reach).
- Enforce a module allowlist inside the `loadModule` function you pass to [`run()`](/interactivity/#browser-entry-with-run) if you want to restrict which module URLs the client runtime may import.
- Add [`remix/middleware/csp`](../src/csp-middleware/README.md) when your deployment requires a Content Security Policy header.

See [trusted content and module loading](../src/component/README.md#trusted-content-and-module-loading) for the full client runtime trust model.
