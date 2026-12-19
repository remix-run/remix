import { createRouter, type RouterContext } from 'remix/router'
import { asyncContext } from 'remix/middleware/async-context'
import { csrf } from 'remix/middleware/csrf'
import { formData } from 'remix/middleware/form-data'
import { render } from 'remix/middleware/render'
import { session } from 'remix/middleware/session'
import { staticFiles } from 'remix/middleware/static'

import { assets, assetServer, loadScriptEntry } from './actions/assets/controller.ts'
import { auth } from './actions/auth/controller.tsx'
import { authLogin } from './actions/auth/login/controller.tsx'
import { authSignup } from './actions/auth/signup/controller.tsx'
import { home } from './actions/home/controller.tsx'
import { schedulesController } from './actions/schedules/controller.tsx'
import { loadAuth } from './middleware/auth.ts'
import { loadDatabase } from './middleware/database.ts'
import { sessionCookie, sessionStorage } from './middleware/session.ts'
import { routes } from './routes.ts'

export const router = createRouter({
  middleware: [
    staticFiles('./public', {
      cacheControl: 'no-store',
      etag: false,
      lastModified: false,
      index: false,
    }),
    session(sessionCookie, sessionStorage),
    formData(),
    csrf(),
    loadDatabase(),
    loadAuth(),
    asyncContext(),
    loadScriptEntry(),
    render({ assets: assetServer }),
  ],
})
type AppContext = RouterContext<typeof router>

declare module 'remix' {
  interface RouterTypes {
    context: AppContext
  }
}

router.map(routes.assets, assets)
router.map(routes.home, home)
router.map(routes.auth, auth)
router.map(routes.auth.login, authLogin)
router.map(routes.auth.signup, authSignup)
router.map(routes.schedules, schedulesController)
