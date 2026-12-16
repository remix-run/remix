import type { HmrTransformContext } from 'remix/bun-hmr'
import { transformComponentsForServer } from 'remix/component-hmr'

export default function transform(source: string, { moduleUrl }: HmrTransformContext) {
  return transformComponentsForServer(source, {
    moduleUrl,
    importSource: 'remix',
    sourceMap: true,
  })
}
