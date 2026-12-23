import { del, get, post, route } from 'remix/routes'

export const assetsBase = '/assets'

export const routes = route({
  assets: `${assetsBase}/*path`,
  img: get('/img/:size/*key'),
  stylesCss: get('/styles.css'),
  faviconIco: get('/favicon.ico'),
  healthz: get('/healthz'),
  healthzPerf: get('/healthz/perf'),

  home: get('/'),
  architecture: get('/architecture'),
  analytics: get('/analytics'),
  analyticsStream: get('/analytics/stream'),
  live: get('/live'),

  products: route('products', {
    category: get('/:category'),
    subcategory: get('/:category/:subcategory'),
    show: get('/:category/:subcategory/:product'),
  }),

  order: route('order', {
    index: get('/'),
    place: post('/'),
  }),

  orderHistory: route('order-history', {
    index: get('/'),
  }),

  wishlist: route('wishlist', {
    index: get('/'),
    toggle: post('/toggle'),
    move: post('/move'),
    createList: post('/lists'),
    renameList: post('/lists/rename'),
    deleteList: del('/lists/:listId'),
  }),

  auth: route('auth', {
    login: post('/login'),
    signup: post('/signup'),
    logout: post('/logout'),
  }),

  api: route('api', {
    search: get('/search'),
    cart: get('/cart'),
    cartAdd: post('/cart/add'),
    cartUpdate: post('/cart/update'),
    cartRemove: post('/cart/remove'),
  }),

  collection: get('/:collection'),
  notFound: get('/*rest'),
})
