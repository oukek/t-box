import type { RuntimeContainer } from '../src/core/app-runtime/containers/runtime'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { watchFirstContact } from '../src/core/app-runtime/containers/startup'

test('only a committed silent document requests a single new container', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const event of ['silent', 'early', 'request', 'closed', 'lost']) {
    let retries = 0
    let commit!: () => void
    let receive!: (message: unknown) => void
    let lost!: () => void
    const messages: unknown[] = []
    const container: RuntimeContainer = {
      embedded: true,
      focus() {},
      documentCommitted: new Promise<void>((resolve) => {
        commit = resolve
      }),
      transport: {
        start(_, onMessage, onLost) {
          receive = onMessage
          lost = onLost
        },
        send() {},
        close() {},
      },
    }
    const { transport } = watchFirstContact(container, () => {
      retries++
    })
    transport.start({}, (message) => messages.push(message), () => {})
    t.mock.timers.tick(5000)
    assert.equal(retries, 0)
    if (event === 'early') {
      receive('first')
    }
    commit()
    await container.documentCommitted
    t.mock.timers.tick(3999)
    assert.equal(retries, 0)
    if (event === 'request') {
      receive('first')
      receive('second')
      assert.deepEqual(messages, ['first', 'second'])
    } else if (event === 'closed') {
      transport.close(false)
    } else if (event === 'lost') {
      lost()
    }
    t.mock.timers.tick(20000)
    assert.equal(retries, event === 'silent' ? 1 : 0, event)
    transport.close(false)
  }
})
