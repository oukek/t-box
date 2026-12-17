import type { AppRelease, MarketEntry } from '@t-box/app-contracts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateRelease } from '@t-box/app-contracts'
import { abandonOpenWith, ackIncomingShare, assignShare, chooseFileReceiver, chooseFilesReceiver, chooseLinkReceiver, chooseReceiver, clearShareSession, dismissIncoming, expireShares, incomingShare, invalidateReceiver, pruneAssignedShare, restoreAssignedShare, shareAwaitingReceipt, shareTarget, takeIncomingShare } from '../src/core/app-runtime/incomingShares'
import { parseOpenWithUrl, preferredLinkReceiver, savePreferredLinkReceiver } from '../src/core/app-runtime/linkReceiver'
import { createReceiverScope } from '../src/core/app-runtime/receiverRegistry'

function installed(appId: string, permissions: string[], grants = permissions): MarketEntry {
  const release: AppRelease = {
    appId,
    releaseId: `${appId}-1`,
    manifest: { id: appId, name: appId, description: '', version: '1.0.0', icon: 'apps', color: 'blue' },
    protocol: 1,
    kind: 'user',
    platforms: ['web'],
    runtime: { type: 'shell' },
    backend: { type: 'none', binding: '' },
    permissions,
    clientTools: [],
    defaultInstalled: false,
  }
  return { release, installation: { appId, releaseId: release.releaseId, generation: 1, targetReleaseId: null, status: 'active', operationId: null, grants } }
}

test('open with only hands the selected file to the assigned app, user and installation', async () => {
  const file = new File(['test bytes'], 'test.txt', { type: 'text/plain' })
  const target = installed('notes', ['shares.receive.files'])
  const other = installed('calendar', ['shares.receive.files'])
  chooseFileReceiver(file)
  assert.equal(shareTarget(installed('ledger', ['shares.receive.files'], []), incomingShare.value!), undefined)
  assert.equal(shareTarget(installed('images', ['shares.receive.images']), incomingShare.value!), undefined)
  assert.equal(assignShare(target, 'owner'), true)
  assert.equal(takeIncomingShare(other, 'owner'), null)
  assert.equal(takeIncomingShare(target, 'another-owner'), null)
  const updated = { ...target, installation: { ...target.installation!, generation: 2 } }
  assert.equal(takeIncomingShare(updated, 'owner'), null)
  const receive = takeIncomingShare(target, 'owner')!
  assert.equal(receive.files.length, 1)
  assert.equal(await receive.files[0]?.text(), 'test bytes')
  assert.equal(await ackIncomingShare(other, 'owner', receive.id), false)
  assert.equal(await ackIncomingShare(target, 'owner', receive.id), true)
  assert.equal(takeIncomingShare(target, 'owner'), null)
})

test('open with is cleared on cancellation, revocation, close and account change', async () => {
  const file = new File(['fixture'], 'receipt.png', { type: 'image/png' })
  const target = installed('notes', ['shares.receive.images'])
  chooseFileReceiver(file)
  await dismissIncoming()
  assert.equal(incomingShare.value, undefined)
  chooseFileReceiver(file)
  assignShare(target, 'owner')
  pruneAssignedShare([installed('notes', ['shares.receive.images'], [])])
  assert.equal(shareAwaitingReceipt(), false)
  chooseFileReceiver(file)
  assignShare(target, 'owner')
  abandonOpenWith('notes')
  assert.equal(takeIncomingShare(target, 'owner'), null)
  chooseFileReceiver(file)
  clearShareSession()
  assert.equal(incomingShare.value, undefined)
})

test('file drop keeps a mixed batch intact and enforces receiver and size limits', async () => {
  const pdf = new File(['%PDF-fixture'], 'file.pdf', { type: 'application/pdf' })
  const image = new File(['image-fixture'], 'image.png', { type: 'image/png' })
  const target = installed('files', ['shares.receive.files'])
  const images = installed('images', ['shares.receive.images'])
  const halfLimit = new File([new Uint8Array(8 * 1024 * 1024)], 'large.bin')
  assert.throws(() => chooseFilesReceiver([]), { code: 'INVALID_ARGUMENTS' })
  assert.throws(() => chooseFilesReceiver(Array.from({ length: 11 }).fill(image)), { code: 'INVALID_ARGUMENTS' })
  assert.throws(() => chooseFilesReceiver([halfLimit, halfLimit, pdf]), { code: 'INVALID_ARGUMENTS' })
  assert.equal(incomingShare.value, undefined)
  chooseFilesReceiver([pdf, image])
  assert.equal(assignShare(images, 'owner'), false)
  assert.equal(assignShare(target, 'owner'), true)
  const delivery = takeIncomingShare(target, 'owner')!
  assert.deepEqual(delivery.files.map((file) => file.name), ['file.pdf', 'image.png'])
  assert.equal(await delivery.files[0]?.text(), '%PDF-fixture')
  assert.equal(await ackIncomingShare(target, 'owner', delivery.id), true)
})

test('a file type registration narrows the installed grant and a targeted drop cannot change recipients', async () => {
  const pdf = new File(['%PDF'], 'test.PDF')
  const png = new File(['image'], 'test.png', { type: 'image/png' })
  const target = installed('reader', ['shares.receive.files'])
  const other = installed('other', ['shares.receive.files'])
  target.release.receiveFileTypes = ['application/pdf', '.pdf']
  assert.doesNotThrow(() => validateRelease(target.release))
  assert.throws(() => validateRelease({ ...target.release, receiveFileTypes: ['*/*'] }))
  assert.throws(() => validateRelease({ ...target.release, permissions: [] }))
  chooseFilesReceiver([png])
  assert.equal(shareTarget(target, incomingShare.value!), undefined)
  await dismissIncoming()
  chooseFilesReceiver([pdf], target.installation!)
  assert.equal(assignShare(other, 'owner'), false)
  assert.equal(assignShare({ ...target, installation: { ...target.installation!, generation: 2 } }, 'owner'), false)
  assert.equal(assignShare(target, 'owner'), true)
  const share = takeIncomingShare(target, 'owner')!
  assert.equal(await share.files[0]?.text(), '%PDF')
  assert.equal(await ackIncomingShare(target, 'owner', share.id), true)
})

test('only the receiving window can take or acknowledge a targeted drop', async () => {
  const target = installed('notes', ['shares.receive.files'])
  chooseFilesReceiver([new File(['data'], 'note.txt')], target.installation!, 'document-window')
  assert.equal(assignShare(target, 'owner'), true)
  abandonOpenWith('notes', 'other-window')
  assert.equal(takeIncomingShare(target, 'owner'), null)
  const share = takeIncomingShare(target, 'owner', 'document-window')!
  assert.equal(await ackIncomingShare(target, 'owner', share.id, 'other-window'), false)
  assert.equal(await ackIncomingShare(target, 'owner', share.id, 'document-window'), true)
})

test('links require a distinct grant, and only deliver the confirmed URL', async () => {
  const url = 'https://example.test/article?q=abc'
  const links = installed('notes', ['shares.receive.links'])
  const text = installed('calendar', ['shares.receive.text'])
  const request = chooseLinkReceiver(url, new AbortController().signal)
  assert.equal(shareTarget(text, incomingShare.value!), undefined)
  assert.equal(shareTarget(installed('notes', ['shares.receive.links'], []), incomingShare.value!), undefined)
  incomingShare.value!.selectReceiver?.({ appId: 'notes', remember: true })
  assert.deepEqual(await request.selection, { appId: 'notes', remember: true })
  assert.equal(assignShare(links, 'user'), true)
  assert.deepEqual(takeIncomingShare(links, 'user'), { id: request.id, url, text: '', files: [] })
  assert.equal(await ackIncomingShare(links, 'user', request.id), true)
})

test('unsafe URLs are rejected and abort clears a pending link chooser', async () => {
  for (const invalid of ['javascript:alert(1)', 'file:///tmp/a', 'https://user:pass@example.test', '/relative', 'https://example.test/a\nb']) {
    assert.throws(() => parseOpenWithUrl(invalid), { code: 'INVALID_ARGUMENTS' })
  }
  const controller = new AbortController()
  const choice = chooseLinkReceiver('http://example.test/', controller.signal)
  controller.abort()
  assert.equal(await choice.selection, undefined)
  assert.equal(incomingShare.value, undefined)
})

test('the preferred link receiver is scoped by account and can be cleared', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } })
  try {
    savePreferredLinkReceiver('account-a', 'notes')
    assert.equal(preferredLinkReceiver('account-a'), 'notes')
    assert.equal(preferredLinkReceiver('account-b'), undefined)
    savePreferredLinkReceiver('account-a')
    assert.equal(preferredLinkReceiver('account-a'), undefined)
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'localStorage', original)
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage')
    }
  }
})

test('temporary delivery keeps its receipt deadline across launch retries and releases the copy once', async () => {
  const target = installed('reader', ['shares.receive.files'])
  const original = new File(['document'], 'original.txt')
  let discarded = 0
  const expiresAt = Date.now() + 3000
  incomingShare.value = { id: 'packet', text: '', files: [original], expiresAt, async discard() {
    discarded++
  } }
  assert.equal(assignShare(target, 'a'), true)
  restoreAssignedShare('packet')
  assert.equal(incomingShare.value?.expiresAt, expiresAt)
  assert.equal(assignShare(target, 'a'), true)
  assert.equal(takeIncomingShare(target, 'a')?.id, 'packet')
  expireShares(expiresAt)
  assert.equal(takeIncomingShare(target, 'a'), null)
  assert.equal(await ackIncomingShare(target, 'a', 'packet'), false)
  assert.equal(shareAwaitingReceipt(), false)
  expireShares(expiresAt + 1)
  assert.equal(discarded, 1)
  assert.equal(await original.text(), 'document')
})

test('expired selections and external shares left by a previous account cannot be assigned', () => {
  const target = installed('reader', ['shares.receive.files'])
  const files = [new File(['original'], 'example.txt')]
  let discarded = 0
  const packet = { id: 'stale', text: '', files, async discard() {
    discarded++
  } }
  incomingShare.value = { ...packet, expiresAt: Date.now() - 1 }
  assert.equal(assignShare(target, 'a'), false)
  assert.equal(incomingShare.value, undefined)
  incomingShare.value = { ...packet, id: 'other' }
  clearShareSession(true)
  assert.equal(assignShare(target, 'b'), false)
  assert.equal(discarded, 2)
})

test('runtime registrations route only to the matching window and expire with that registration', async () => {
  const reader = installed('independent-reader', ['shares.receive.files'])
  reader.release.receivers = 'runtime'
  const scope = createReceiverScope(reader.release.appId, 'pdf-window', invalidateReceiver)
  const other = createReceiverScope(reader.release.appId, 'text-window', invalidateReceiver)
  const register = (id: string) => scope.request('cooperation.register', { registrationId: id, receivers: { fileTypes: ['.pdf'] } }, reader)
  try {
    const file = Object.assign(new File(['chosen'], 'selected.PDF'), { unrelated: new File(['secret'], 'private.pdf') })
    const choice = chooseReceiver({ file }, new AbortController().signal, 'sender')
    const pending = incomingShare.value!
    assert.equal(shareTarget(reader, pending), undefined)
    assert.throws(() => scope.request('cooperation.register', { registrationId: 'bad', receivers: { linkHosts: ['*'] } }, reader))
    other.request('cooperation.register', { registrationId: 'text', receivers: { fileTypes: ['.txt'] } }, reader)
    register('v1')
    const stale = shareTarget(reader, pending)!
    register('v2')
    scope.request('cooperation.unregister', { registrationId: 'v1' })
    assert.equal(assignShare(reader, 'a', stale), false)
    const target = shareTarget(reader, pending)!
    assert.equal(target.windowKey, 'pdf-window')
    pending.selectReceiver!({ appId: target.appId, target, remember: false })
    assert.equal(assignShare(reader, 'a', (await choice.selection)?.target), true)
    assert.equal(takeIncomingShare(reader, 'a', 'text-window'), null)
    assert.equal(takeIncomingShare(reader, 'b', 'pdf-window'), null)
    const files = takeIncomingShare(reader, 'a', 'pdf-window')!.files
    assert.equal(files.length, 1)
    assert.equal(await files[0]!.text(), 'chosen')
    assert.equal('unrelated' in files[0]!, false)
    scope.clear()
    assert.equal(shareAwaitingReceipt(), false)
    register('v3')
    assert.equal(takeIncomingShare(reader, 'a', 'pdf-window'), null)
  } finally {
    clearShareSession()
    scope.clear()
    other.clear()
  }
})

test('installed declarations enable cold launch and intersect with runtime filters and grants', async () => {
  const reader = installed('reader', ['shares.receive.links', 'shares.receive.actions', 'shares.receive.files'])
  reader.release.receivers = { linkHosts: ['example.test'], actions: ['review'], fileTypes: ['.pdf'] }
  assert.doesNotThrow(() => validateRelease(reader.release))
  for (const receivers of [{ linkHosts: ['*.test'] }, { actions: ['review', 'review'] }, { fileTypes: ['*/*'] }, { other: true }, {}]) {
    assert.throws(() => validateRelease({ ...reader.release, receivers } as AppRelease))
  }
  const signal = new AbortController().signal
  const scope = createReceiverScope('reader', 'reader', invalidateReceiver)
  try {
    chooseReceiver({ url: 'https://example.test/a' }, signal)
    assert.ok(shareTarget(reader, incomingShare.value!))
    await dismissIncoming()
    scope.request('cooperation.register', { registrationId: 'live', receivers: { linkHosts: ['*'] } }, reader)
    chooseReceiver({ url: 'https://example.test.evil.test/a' }, signal)
    assert.equal(shareTarget(reader, incomingShare.value!), undefined)
    await dismissIncoming()
    const action = { id: 'review', params: { title: 'draft' } }
    chooseReceiver({ action }, signal, 'source')
    assert.equal(shareTarget(reader, incomingShare.value!), undefined)
    scope.clear()
    assert.ok(assignShare(reader, 'a'))
    action.params.title = 'changed'
    assert.equal(takeIncomingShare(reader, 'a')?.action?.params.title, 'draft')
    pruneAssignedShare([reader, installed('source', ['actions.call'], [])])
    assert.equal(shareAwaitingReceipt(), false)
    for (const input of [{ action, url: 'https://example.test' }, { action: { id: 'review', params: { private: {} } } }, { file: new File([], '../a.pdf') }, { file: new File([], 'a.pdf'), appId: 'reader' }]) {
      assert.throws(() => chooseReceiver(input, signal))
    }
  } finally {
    scope.clear()
    clearShareSession()
  }
})
