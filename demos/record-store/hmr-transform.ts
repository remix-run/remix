import type { HmrTransformContext } from 'remix/bun-hmr'
import { transformComponentsForServer } from 'remix/component-hmr'

export default function transform(source: string, { url }: HmrTransformContext) {
  return transformComponentsForServer(source, {
    moduleUrl: url,
    importSource: 'remix',
    sourceMap: true,
  })
}
