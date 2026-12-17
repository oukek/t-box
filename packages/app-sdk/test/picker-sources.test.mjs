import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserFileSources, pickerOptions, pickerSources, validateLocalSelection } from '../dist/browser-picker.js'

test('picker sources preserve menu order and file type constraints', () => {
  const combined = pickerOptions({ sources: ['files', 'camera', 'photos', 'camera'] })
  assert.deepEqual(combined.sources, ['files', 'camera', 'photos'])
  assert.equal(combined.accept, '')
  assert.equal(pickerOptions({ sources: ['camera', 'photos'] }).accept, 'image/*')
  assert.equal(pickerOptions({ sources: ['camera'], accept: 'image/png' }).accept, 'image/png')
  assert.equal(pickerOptions({ source: 'photos' }).accept, 'image/*')
  assert.deepEqual(pickerOptions(combined), combined)
})

test('invalid or ambiguous picker sources fail before opening the picker', () => {
  for (const options of [{ sources: [] }, { sources: 'camera' }, { sources: ['unknown'] }, { sources: ['files'], source: 'photos' }]) {
    assert.throws(() => pickerOptions(options))
  }
})

test('desktop and touchscreen laptops resolve image requests to a single file chooser', () => {
  const input = { files: [], capture: '' }
  for (const device of [
    { platform: 'MacIntel', userAgent: 'Macintosh', maxTouchPoints: 0 },
    { platform: 'Win32', userAgent: 'Windows NT', maxTouchPoints: 10 },
  ]) {
    const available = browserFileSources(device, input)
    assert.deepEqual(available, ['files'])
    for (const sources of [['camera', 'photos'], ['photos'], ['photos', 'camera', 'files']]) {
      assert.deepEqual(pickerSources({ sources }, available), ['files'])
    }
    assert.deepEqual(pickerSources({ sources: ['camera'] }, available), [])
  }
})

test('mobile browser capture requires a capture hint and a compatible format; iPad desktop UA stays mobile', () => {
  for (const device of [
    { userAgent: 'Android', platform: 'Linux armv8l' },
    { userAgent: 'iPhone', platform: 'iPhone' },
    { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 },
  ]) {
    const available = browserFileSources(device, { files: [], capture: '' })
    const sources = ['photos', 'camera', 'files']
    assert.deepEqual(pickerSources({ sources, accept: 'image/jpeg,.pdf' }, available), sources)
    assert.deepEqual(pickerSources({ sources, accept: '.csv' }, available), ['files'])
    assert.deepEqual(pickerSources({ sources, accept: '.png' }, available), ['photos', 'files'])
    assert.deepEqual(pickerSources({ sources, accept: '.png' }, available, true), sources)
    assert.deepEqual(browserFileSources(device, { files: [] }), ['photos', 'files'])
    assert.deepEqual(browserFileSources(device, {}), [])
  }
})

test('desktop filters are checked after selection even if the operating system overrides them', () => {
  const file = new File(['a'], 'test.PDF', { type: 'application/pdf' })
  assert.deepEqual(validateLocalSelection([file], { accept: '.pdf,image/jpeg' }), [file])
  assert.throws(() => validateLocalSelection([file], { accept: 'image/*' }), { code: 'INVALID_ARGUMENTS' })
})

test('legacy native host can fall back to files for photo selection without hiding permission denial', async () => {
  const { createAppClient } = await import('../dist/index.js')
  let code = 'METHOD_UNAVAILABLE'
  const client = createAppClient({
    nativeFilePicker: true,
    listen: () => () => {},
    close() {},
    async call() {
      throw Object.assign(new Error('test'), { code })
    },
  })
  try {
    const options = { sources: ['camera', 'photos'] }
    assert.deepEqual(await client.files.selectLocal.pickerSources(options), ['files'])
    code = 'DEVICE_PERMISSION_DENIED'
    await assert.rejects(client.files.selectLocal.pickerSources(options), { code })
  } finally {
    client.dispose()
  }
})
