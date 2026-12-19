import { constants as zlibConstants } from 'node:zlib'
import { createRouter, type RouterContext } from 'remix/router'
import type { Cookie } from 'remix/cookie'
import { asyncContext } from 'remix/middleware/async-context'
import { compression } from 'remix/middleware/compression'
import { csp } from 'remix/middleware/csp'
import { formData } from 'remix/middleware/form-data'
import { logger } from 'remix/middleware/logger'
import { methodOverride } from 'remix/middleware/method-override'
import { render } from 'remix/middleware/render'
import { session } from 'remix/middleware/session'
import { staticFiles } from 'remix/middleware/static'
import type { SessionStorage } from 'remix/session'

import apiController from './actions/api/controller.tsx'
import authController from './actions/auth/controller.tsx'
import rootController from './actions/controller.tsx'
import orderController from './actions/order/controller.tsx'
import orderHistoryController from './actions/order-history/controller.tsx'
import productsController from './actions/products/controller.tsx'
import wishlistController from './actions/wishlist/controller.tsx'
import { loadAssetEntry } from './middleware/asset-entry.ts'
import { loadAuth } from './middleware/auth.ts'
import { loadDatabase } from './middleware/database.ts'
import { securityHeaders } from './middleware/security.ts'
import { sessionCookie, sessionStorage } from './middleware/session.ts'
import { loadShellState, recordTelemetry } from './middleware/telemetry.ts'
import { routes } from './routes.ts'
import { assets, browserHmrChannel } from './utils/assets.ts'

type AppContext = RouterContext<ReturnType<typeof createStarMasterRouter>>

declare module 'remix' {
  interface RouterTypes {
    context: AppContext
  }
}

export interface StarMasterRouterOptions {
  sessionCookie?: Cookie
  sessionStorage?: SessionStorage
}

export function createStarMasterRouter(options?: StarMasterRouterOptions) {
  let cookie = options?.sessionCookie ?? sessionCookie
  let storage = options?.sessionStorage ?? sessionStorage

  let router = createRouter({
    middleware: [
      ...(process.env.NODE_ENV === 'development' ? [logger()] : []),
      recordTelemetry(),
      securityHeaders(),
      compression({
        brotli: {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
          },
        },
        zlib: { level: 4 },
      }),
      staticFiles('./public', {
        cacheControl: 'public, max-age=31536000, immutable',
        etag: 'weak',
        lastModified: true,
      }),
      formData(),
      methodOverride(),
      session(cookie, storage),
      asyncContext(),
      loadDatabase(),
      loadAssetEntry(),
      loadAuth(),
      loadShellState(),
      csp({
        policy({ nonce }) {
          return {
            defaultSrc: ["'self'"],
            fontSrc: ["'self'"],
            scriptSrc: ["'self'", "'inline-speculation-rules'", `'nonce-${nonce}'`],
            styleSrc: ["'self'", `'nonce-${nonce}'`],
            styleSrcAttr: ["'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            connectSrc: browserHmrChannel
              ? ["'self'", new URL(browserHmrChannel.url).origin]
              : ["'self'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'self'"],
          }
        },
      }),
      render({ assets }),
    ],
  })

  // Map specific sub-routers before root catch-all /:collection and /*rest
  router.map(routes.products, productsController)
  router.map(routes.order, orderController)
  router.map(routes.orderHistory, orderHistoryController)
  router.map(routes.wishlist, wishlistController)
  router.map(routes.auth, authController)
  router.map(routes.api, apiController)
  router.map(routes, rootController)

  return router
}
