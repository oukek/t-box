// Pin the same published, content-addressed bytes that the market installs.
import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { deploymentEnvironment } from '../deploy/settings.mjs'
import { isTransientReadCode, readRelease, readReleaseJson, ReleaseReadError } from './release-read.mjs'

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
export async function bundleDesktopApplications(directory, origin, releases, guests, { request, pause, warn = console.warn, deployment } = {}) {
  // Only the build's anonymous reads can change hosts. Keep the published
  // entry URL and digest as the authority for both sources.
  let resourceOrigin = origin
  async function download(appId, digest, name, limit, read = readRelease) {
    const key = '/' + appId + '/' + digest + '/' + name
    const get = () => read(resourceOrigin + key, { request, pause, warn, label: appId + '/' + name, limit })
    try {
      return await get()
    } catch (error) {
      if (!deployment || resourceOrigin !== origin || !(error instanceof ReleaseReadError) || !isTransientReadCode(error.code)) {
        throw error
      }
      const settings = deploymentEnvironment(deployment)
      if (settings.APP_ARTIFACT_ORIGIN !== origin) {
        throw error
      }
      resourceOrigin = 'https://' + settings.APPS_OSS_BUCKET + '.' + new URL(settings.OSS_ENDPOINT).hostname
      warn('::warning::' + error.message + '，本次构建改从公开 OSS 读取内置应用并校验摘要，应用访问地址保持不变')
      return get()
    }
  }
  const present = new Set()
  await rm(directory, { recursive: true, force: true })
  await mkdir(directory, { recursive: true })
  for (const { appId, runtime } of releases) {
    const digest = runtime.integrity?.slice(7)
    if (!/^[a-z][\w-]{0,63}$/.test(appId) || !/^[a-f0-9]{64}$/.test(digest) || runtime.entryUrl !== origin + '/' + appId + '/' + digest + '/') {
      throw new Error('已发布的桌面资源地址无效 ' + appId)
    }
    const manifest = await download(appId, digest, 'artifact.json', 1024 * 1024, readReleaseJson)
    const files = Object.entries(manifest.files)
    if (manifest.protocol !== 1 || manifest.appId !== appId || manifest.digest !== digest || !manifest.files['index.html'] || files.length > 2000 || hash(JSON.stringify(manifest.files)) !== digest) {
      throw new Error('资源清单校验失败 ' + appId)
    }
    const root = path.join(directory, appId, digest)
    let remaining = 20 * 1024 * 1024
    for (const [name, checksum] of files) {
      if (!name.split('/').every((part) => /^[\w@-][\w.@-]*$/.test(part))) {
        throw new Error('资源路径无效')
      }
      const bytes = await download(appId, digest, name, Math.min(remaining, 5 * 1024 * 1024))
      if (hash(bytes) !== checksum) {
        throw new Error('文件摘要不匹配 ' + name)
      }
      remaining -= bytes.length
      await mkdir(path.dirname(path.join(root, name)), { recursive: true })
      await writeFile(path.join(root, name), bytes)
    }
    await writeFile(root + '.complete', JSON.stringify(manifest.files))
    present.add(runtime.entryUrl)
  }
  if (guests.protocol !== 1 || !guests.applications.every((release) => present.has(release.runtime.entryUrl))) {
    throw new Error('内置目录与发布版本不一致，请重新构建')
  }
  await writeFile(path.join(directory, 'index.json'), JSON.stringify(guests))
}
