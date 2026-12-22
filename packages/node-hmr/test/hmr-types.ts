import type { run } from '../src/index.ts'
import type { ImportMetaHot as RuntimeImportMetaHot } from '../src/lib/runtime.ts'
import type {} from '../src/types.d.ts'

type Assert<constraint extends true> = constraint
type AmbientImportMetaHot = NonNullable<ImportMeta['hot']>

type _AmbientMatchesRuntime = Assert<
  AmbientImportMetaHot extends RuntimeImportMetaHot
    ? RuntimeImportMetaHot extends AmbientImportMetaHot
      ? true
      : false
    : false
>

declare let _fetchShorthand: typeof run
const _checkFetchShorthand = () => {
  let a = _fetchShorthand('./server.ts', { browserHmrChannel: 'fetch' })
  let _aFetch: (request: Request) => Response | null = a.fetch

  let b = _fetchShorthand('./server.ts', { browserHmrChannel: { mode: 'fetch', pathname: '/hmr' } })
  let _bFetch: (request: Request) => Response | null = b.fetch

  let c = _fetchShorthand('./server.ts', { browserHmrChannel: 'server' })
  let _cFetch: ((request: Request) => Response | null) | undefined = c.fetch

  let d = _fetchShorthand('./server.ts')
  let _dFetch: ((request: Request) => Response | null) | undefined = d.fetch

  return [_aFetch, _bFetch, _cFetch, _dFetch]
}
void _checkFetchShorthand
