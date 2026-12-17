import { Buffer } from 'node:buffer'
import { randomInt, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'
import { APPLICATION_FRAME_SANDBOX } from '../../app/src/core/app-runtime/sandbox'

test('登录、OS、设备会话、账号安全与资源容量在桌面和手机上可用', async ({ page }) => {
  if (!/^(?:t_box_ci|t_box_test_[a-z0-9_]+)$/.test(process.env.MYSQL_DATABASE || '')) {
    throw new Error('Browser tests require a disposable database')
  }
  // Provision the SMS-free fixture only in the disposable database. Exercise the real public login UI.
  const { createDataSource } = await import(pathToFileURL(resolve('api/dist/db/data-source.js')).href)
  const { PlatformService } = await import(pathToFileURL(resolve('api/dist/platform/service.js')).href)
  const source = await createDataSource().initialize()
  const phone = '139' + randomInt(10000000, 100000000)
  const code = String(randomInt(100000, 1000000))
  try {
    await new PlatformService(source).phoneLogin.reviews.create({ phone, code, nickname: '浏览器验收' }, randomUUID())
  } finally {
    await source.destroy()
  }
  await page.goto('/')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await page.context().setOffline(true)
  await page.reload()
  await expect(page.getByText(/当前离线，本地计算可继续使用/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'OS 应用桌面' })).toBeVisible()
  await page.context().setOffline(false)
  await page.reload()
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByPlaceholder('请输入手机号').fill(phone)
  await page.getByPlaceholder('6 位验证码').fill(code)
  await page.getByRole('button', { name: '登录 / 注册' }).click()
  await expect(page.getByRole('button', { name: '打开账号设置' })).toBeVisible()
  await page.getByRole('button', { name: /^打开方舟 AI/ }).click()
  await expect(page.getByRole('region', { name: 'AI 对话' })).toBeVisible()
  await page.getByRole('button', { name: /^(收起 AI|返回工作区)$/ }).click()
  await expect(page.getByRole('region', { name: 'OS 应用桌面' })).toBeVisible()
  const settings = page.getByRole('button', { name: '打开设置', exact: true })
  await expect(settings).toBeVisible()
  // First login installs system applications asynchronously; wait for the launchable state.
  await expect(settings).not.toContainText(/准备中|暂不可用/, { timeout: 15_000 })
  await settings.click()
  await expect(page.getByRole('button', { name: '查看账号信息与安全设置' })).toBeVisible()
  await page.getByRole('button', { name: '查看账号信息与安全设置' }).click()
  await page.getByRole('button', { name: /登录设备/ }).click()
  const devices = page.getByRole('dialog', { name: '登录设备', exact: true })
  await expect(devices.getByText('当前设备', { exact: true })).toBeVisible()
  await devices.getByRole('button', { name: '关闭', exact: true }).last().click()
  // Review credentials are managed by the administrator, not editable from the device.
  await expect(page.getByRole('button', { name: /手机号.*后台维护/ })).toBeDisabled()
  await expect(page.getByRole('button', { name: /微信.*后台维护/ })).toBeDisabled()
  await page.goto('/#/ai/resources')
  await expect(page.getByText(/\d+ \/ \d+ 个文件/)).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  expect(overflow, '页面不应横向溢出').toBe(false)
  await page.reload()
  await expect(page.getByText(/\d+ \/ \d+ 个文件/)).toBeVisible()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=', 'base64')
  const filename = 'OSS访问验收.png'
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '上传', exact: true }).click()
  const pickFile = page.getByRole('button', { name: /^选择文件/ })
  if (await pickFile.isVisible()) {
    await pickFile.click()
  }
  await (await chooser).setFiles({ name: filename, mimeType: 'image/png', buffer: png })
  // Existing local resources still use the authorized API content route.
  await expect(page.getByRole('img', { name: filename })).toBeVisible()
  let ossReads = 0
  await page.route('https://tboxos.oss-cn-hangzhou.aliyuncs.com/uploads/resources/**', async (route) => {
    const headers = route.request().headers()
    expect(headers.authorization).toBeUndefined()
    expect(headers.cookie).toBeUndefined()
    expect(headers.referer).toBeUndefined()
    expect(new URL(route.request().url()).search).toBe('')
    ossReads++
    await route.fulfill({ status: 200, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: png })
  })
  let originsRead = 0
  await page.route('**/api/v1/resources/storage', async (route) => {
    expect(route.request().headers().authorization).toBeUndefined()
    expect(route.request().headers().cookie).toBeUndefined()
    originsRead++
    await route.fulfill({ json: { data: { origin: 'https://tboxos.oss-cn-hangzhou.aliyuncs.com' } } })
  })
  await page.route('**/api/v1/resources/library', async (route) => {
    if (route.request().method() !== 'GET') {
      return route.continue()
    }
    const response = await route.fetch()
    const payload = await response.json()
    payload.data = payload.data.map((row: { file?: { id: string } }) => row.file ? { ...row, file: { ...row.file, path: `uploads/resources/${row.file.id}` } } : row)
    await route.fulfill({ response, json: payload })
  })
  await page.route('**/api/v1/resources/*/access', async () => {
    throw new Error('Public OSS downloads must not request a signature')
  })
  await page.reload()
  await expect(page.getByRole('img', { name: filename })).toBeVisible()
  expect(ossReads).toBeGreaterThan(0)
  await page.getByRole('img', { name: filename }).click()
  // The system save picker has no Playwright download event. Exercise the browser download route.
  await page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })
  })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载文件', exact: true }).click()
  const saved = await download
  expect(saved.suggestedFilename()).toBe(filename)
  expect(await readFile(await saved.path())).toEqual(png)
  expect(ossReads).toBeGreaterThan(1)
  expect(originsRead).toBe(1)
})

test('独立应用沙箱允许本地表单 submit 事件，CSP 继续阻止原生表单导航', async ({ page }) => {
  let submissions = 0
  await page.route('https://form-navigation.invalid/**', (route) => {
    submissions++
    return route.abort()
  })
  await page.goto('/')
  const content = `<html><head><meta http-equiv="Content-Security-Policy" content="form-action 'none'"></head><body>
    <form action="https://form-navigation.invalid/"><label>数字<input aria-label="数字" value="1"></label><button type="submit">计算</button></form>
    <output aria-label="提交结果">尚未计算</output>
    <script>let count = 0; document.querySelector('form').addEventListener('submit', event => {
      event.preventDefault(); document.querySelector('output').textContent = '已计算 ' + (++count) + ' 次';
    });</script></body></html>`
  await page.setContent('<iframe title="表单沙箱回归"></iframe>')
  await page.locator('iframe').evaluate((frame, values) => {
    const element = frame as HTMLIFrameElement
    element.setAttribute('sandbox', values.sandbox)
    element.srcdoc = values.content
  }, { sandbox: APPLICATION_FRAME_SANDBOX, content })
  const frame = page.frameLocator('iframe')
  await frame.getByRole('button', { name: '计算', exact: true }).click()
  await expect(frame.getByLabel('提交结果')).toHaveText('已计算 1 次')
  await frame.getByLabel('数字').press('Enter')
  await expect(frame.getByLabel('提交结果')).toHaveText('已计算 2 次')
  // A non-intercepted native submission remains blocked by the artifact policy.
  await frame.locator('form').evaluate((form) => {
    document.addEventListener('securitypolicyviolation', (event) => {
      if (event.violatedDirective === 'form-action') {
        document.body.dataset.formBlocked = 'true'
      }
    })
    const replacement = form.cloneNode(true)
    form.replaceWith(replacement)
  })
  await frame.getByRole('button', { name: '计算', exact: true }).click()
  await expect(frame.locator('body')).toHaveAttribute('data-form-blocked', 'true')
  await expect(frame.getByLabel('提交结果')).toHaveText('已计算 2 次')
  await expect(frame.getByLabel('数字')).toBeVisible()
  expect(submissions).toBe(0)
})
