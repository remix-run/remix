import assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { processTemplateFile } from './process-template-file.ts'

describe('processTemplateFile', () => {
  it('removes inline template remove blocks and formats supported files', async () => {
    assert.equal(
      await processTemplateFile(
        [
          'export const values = [',
          "  'app',",
          "  /* remix-template:remove-start This is only needed inside the Remix monorepo. */'repo',/* remix-template:remove-end */",
          "  'node_modules',",
          ']',
          '',
        ].join('\n'),
        'template.ts',
      ),
      ['export const values = [', "  'app',", '', "  'node_modules',", ']', ''].join('\n'),
    )
    assert.equal(
      await processTemplateFile(
        'let value = /* remix-template:remove-start */internal/* remix-template:remove-end */ 1',
        'template.ts',
      ),
      'let value = 1\n',
    )
  })

  it('removes multiline template remove blocks without formatting unsupported file types', async () => {
    assert.equal(
      await processTemplateFile(
        [
          'before',
          '/* remix-template:remove-start */',
          'internal',
          '/* remix-template:remove-end */',
          'after',
        ].join('\n'),
        'template.txt',
      ),
      ['before', '', 'after'].join('\n'),
    )
  })

  it('leaves files without remove blocks unformatted', async () => {
    assert.equal(await processTemplateFile('let value = 1', 'template.ts'), 'let value = 1')
  })

  it('throws on unmatched remove markers', async () => {
    await assert.rejects(
      () => processTemplateFile('before /* remix-template:remove-start */ after', 'template.txt'),
      { message: 'Unmatched template remove marker: /* remix-template:remove-start */' },
    )
    await assert.rejects(
      () => processTemplateFile('before /* remix-template:remove-end */ after', 'template.txt'),
      { message: 'Unmatched template remove marker: /* remix-template:remove-end */' },
    )
  })

  it('throws when a template directive is unknown', async () => {
    await assert.rejects(
      () => processTemplateFile('before /* remix-template:remove-strat */ after', 'template.txt'),
      { message: 'Unknown template directive: /* remix-template:remove-strat */' },
    )
  })
})
