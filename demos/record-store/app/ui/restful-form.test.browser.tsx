import * as assert from 'remix/assert'
import { render } from 'remix/component/test'
import { describe, it } from 'remix/test'
import { RestfulForm } from './restful-form.tsx'

describe('RestfulForm', () => {
  it('renders native GET and POST forms without a hidden method input', (t) => {
    let defaultView = render(<RestfulForm />)
    t.after(defaultView.cleanup)
    assert.equal((defaultView.$('form') as HTMLFormElement).method, 'get')
    assert.equal(defaultView.$('input[type="hidden"]'), null)

    let getView = render(<RestfulForm method="GET" />)
    t.after(getView.cleanup)
    assert.equal((getView.$('form') as HTMLFormElement).method, 'get')
    assert.equal(getView.$('input[type="hidden"]'), null)

    let postView = render(<RestfulForm method="POST" />)
    t.after(postView.cleanup)
    assert.equal((postView.$('form') as HTMLFormElement).method, 'post')
    assert.equal(postView.$('input[type="hidden"]'), null)
  })

  it('renders POST with a hidden method override for PUT, PATCH, DELETE, and custom field names', (t) => {
    for (let method of ['PUT', 'PATCH', 'DELETE'] as const) {
      let { $, cleanup } = render(<RestfulForm method={method} />)
      t.after(cleanup)
      let form = $('form') as HTMLFormElement
      let hidden = $('input[type="hidden"]') as HTMLInputElement
      assert.equal(form.method, 'post')
      assert.notEqual(hidden, null)
      assert.equal(hidden.name, '_method')
      assert.equal(hidden.value, method)
    }

    let custom = render(<RestfulForm method="PUT" methodOverrideField="__method" />)
    t.after(custom.cleanup)
    let hidden = custom.$('input[type="hidden"]') as HTMLInputElement
    assert.equal(hidden.name, '__method')
    assert.equal(hidden.value, 'PUT')
  })

  it('forwards form props and renders children alongside any hidden method input', (t) => {
    let { $, cleanup } = render(
      <RestfulForm method="PUT" action="/submit" id="my-form">
        <input type="text" name="title" data-testid="title-input" />
      </RestfulForm>,
    )
    t.after(cleanup)
    let form = $('form') as HTMLFormElement
    assert.equal(new URL(form.action).pathname, '/submit')
    assert.equal(form.id, 'my-form')
    assert.notEqual($('input[type="hidden"][name="_method"][value="PUT"]'), null)
    assert.notEqual($('[data-testid="title-input"]'), null)
  })
})
