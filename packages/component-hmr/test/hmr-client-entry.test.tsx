import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import {
  browserStartupTimeout,
  createNodeHmrFixture,
  getClientFieldSource,
  startNodeHmrFixtureServer,
  write,
} from './hmr-fixture.tsx'
import type { NodeHmrFixture, NodeHmrTestServer } from './hmr-fixture.tsx'

const isBun = 'Bun' in globalThis

describe('component-hmr node-hmr client entries', { skip: isBun }, () => {
  it('updates hydration boundaries in fresh responses when clientEntry is added or removed through node-hmr', async (t) => {
    let fixture = await createNodeHmrFixture({ serverImportsClientField: true })
    let server: NodeHmrTestServer | undefined
    t.after(async () => {
      await server?.close()
      await fixture.close()
    })

    try {
      await write(
        fixture.rootDir,
        'app/ClientField.tsx',
        getClientFieldSource({ clientEntry: false, child: 'Client: plain' }),
      )
      server = await startNodeHmrFixtureServer(fixture)
      await assertFreshClientFieldResponses(server, 'Client: plain', false)

      await editClientField(fixture, server, 'Client: plain render edit', false)
      assert.equal(server.readyCount, 1)

      await editClientField(fixture, server, 'Client: entry added', true, {
        expectRestart: true,
      })
      assert.equal(server.readyCount, 2)

      await editClientField(fixture, server, 'Client: entry render edit', true)
      assert.equal(server.readyCount, 2)

      await editClientField(fixture, server, 'Client: entry removed', false, {
        expectRestart: true,
      })
      assert.equal(server.readyCount, 3)

      await editClientField(fixture, server, 'Client: plain after removal', false)
      assert.equal(server.readyCount, 3)
    } catch (error) {
      throw new Error(`${String(error)}\n${server?.output}`, { cause: error })
    }
  })
})

async function editClientField(
  fixture: NodeHmrFixture,
  server: NodeHmrTestServer,
  text: string,
  clientEntry: boolean,
  options: { expectRestart?: boolean } = {},
): Promise<void> {
  // node-hmr logs the change after marking itself not ready, and the proxy holds requests until
  // the runner is ready again, so responses after this log reflect the edit.
  let nextReadyIndex = server.readyCount
  let observed = server.waitForOutput(/(hmr update|restart) .*app\/ClientField\.tsx/)
  await write(
    fixture.rootDir,
    'app/ClientField.tsx',
    getClientFieldSource({ child: text, clientEntry }),
  )
  await observed
  if (options.expectRestart) {
    // Wait for the replacement child before starting the fetch timeout so restart startup and
    // cold asset compilation each get their own budget.
    await server.waitForReady(nextReadyIndex)
  }

  await assertFreshClientFieldResponses(server, text, clientEntry)
}

async function assertFreshClientFieldResponses(
  server: NodeHmrTestServer,
  text: string,
  clientEntry: boolean,
): Promise<void> {
  // Check a second request too: stale wrapper metadata persists beyond the first response.
  for (let request = 0; request < 2; request++) {
    let response = await fetch(server.baseUrl, {
      signal: AbortSignal.timeout(browserStartupTimeout),
    })
    let html = await response.text()
    assert.equal(response.status, 200, html)
    assert.ok(html.includes(text), html)
    let boundaries = [...html.matchAll(/<!-- rmx:h:([^ ]+) -->/g)]
    assert.equal(boundaries.length, clientEntry ? 1 : 0, html)
    assert.equal([...html.matchAll(/<!-- \/rmx:h -->/g)].length, clientEntry ? 1 : 0, html)

    let dataScript = html.match(/<script type="application\/json" id="rmx-data">(.*?)<\/script>/s)
    if (clientEntry) {
      assert.ok(dataScript, html)
      let data = JSON.parse(dataScript[1])
      assert.deepEqual(Object.keys(data.h), [boundaries[0][1]])
      assert.equal(data.h[boundaries[0][1]].exportName, 'ClientField')
    } else {
      assert.equal(dataScript, null, html)
    }
  }
}
