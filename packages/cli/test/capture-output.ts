import * as process from 'node:process'

export function withTTY<result>(
  stream: NodeJS.WriteStream,
  isTTY: boolean,
  callback: () => Promise<result>,
): Promise<result>
export function withTTY<result>(
  stream: NodeJS.WriteStream,
  isTTY: boolean,
  callback: () => result,
): result
export function withTTY<result>(
  stream: NodeJS.WriteStream,
  isTTY: boolean,
  callback: () => Promise<result> | result,
): Promise<result> | result {
  let previous = Object.getOwnPropertyDescriptor(stream, 'isTTY')
  Object.defineProperty(stream, 'isTTY', {
    configurable: true,
    value: isTTY,
  })

  try {
    let result = callback()
    if (result instanceof Promise) {
      return result.finally(() => restoreTTY(stream, previous))
    }

    restoreTTY(stream, previous)
    return result
  } catch (error) {
    restoreTTY(stream, previous)
    throw error
  }
}

export function withCapturedWrites<result>(
  stream: NodeJS.WriteStream,
  callback: (writes: string[]) => Promise<result>,
): Promise<result>
export function withCapturedWrites<result>(
  stream: NodeJS.WriteStream,
  callback: (writes: string[]) => result,
): result
export function withCapturedWrites<result>(
  stream: NodeJS.WriteStream,
  callback: (writes: string[]) => Promise<result> | result,
): Promise<result> | result {
  let writes: string[] = []
  let originalWrite = stream.write

  stream.write = ((chunk: string | Uint8Array) => {
    writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return true
  }) as typeof stream.write

  let restore = () => {
    stream.write = originalWrite
  }

  try {
    let result = callback(writes)
    if (result instanceof Promise) {
      return result.finally(restore)
    }

    restore()
    return result
  } catch (error) {
    restore()
    throw error
  }
}

export async function captureOutput(
  callback: () => Promise<number>,
  { stderrTTY = false, stdoutTTY = false } = {},
): Promise<{ exitCode: number; stderr: string; stdout: string }> {
  return await withTTY(process.stdout, stdoutTTY, () =>
    withTTY(process.stderr, stderrTTY, () =>
      withCapturedWrites(process.stdout, (stdoutWrites) =>
        withCapturedWrites(process.stderr, async (stderrWrites) => {
          let exitCode = await callback()
          return {
            exitCode,
            stderr: stderrWrites.join(''),
            stdout: stdoutWrites.join(''),
          }
        }),
      ),
    ),
  )
}

function restoreTTY(stream: NodeJS.WriteStream, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor == null) {
    delete (stream as { isTTY?: boolean }).isTTY
    return
  }

  Object.defineProperty(stream, 'isTTY', descriptor)
}
