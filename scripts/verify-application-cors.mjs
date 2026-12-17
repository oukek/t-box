import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { adminClient, httpsUrl } from './local-release-admin.mjs'

// Only use the configured public origin. Never forward the admin session or follow a release URL to another host.
export async function verifyWebAccess(Verifier, origin, host, appId, runtime, fetcher = fetch) {
  const digest = /^sha256-([0-9a-f]{64})$/.exec(runtime?.integrity)?.[1]
  const base = `${origin}/${appId}/${digest}/`
  if (!digest || runtime.type !== 'web' || runtime.entryUrl !== base || origin === host) {
    throw new Error('应用地址或摘要不符合独立产物域名约定')
  }
  const denied = []
  const verifier = new Verifier(origin, async (url, options) => {
    const response = await fetcher(url, { ...options, credentials: 'omit', headers: { Origin: host }, redirect: 'error' })
    const allowed = response.headers.get('access-control-allow-origin')
    if (allowed !== '*' && allowed !== host) {
      denied.push(url.slice(base.length))
    }
    return response
  })
  const { fileCount } = await verifier.verify(appId, digest)
  return { requests: fileCount + 1, denied }
}

async function run() {
  const { loadPlan } = await import('./local-release-plan.mjs')
  const { OssApplicationArtifacts } = await import('../api/dist/application-platform/oss-artifacts.js')
  const { targets } = await loadPlan()
  const apps = targets.filter((target) => target.runtime === 'web')
  if (!apps.length) {
    throw new Error('发布计划中没有独立应用')
  }
  const origin = httpsUrl(process.argv[2], '产物域名')
  if (origin !== new URL(origin).origin) {
    throw new Error('仅填写产物域名，不含路径')
  }
  const host = new URL(httpsUrl(process.env.TBOX_RELEASE_WEB, 'TBOX_RELEASE_WEB')).origin
  const api = httpsUrl(process.env.TBOX_RELEASE_API, 'TBOX_RELEASE_API')
  const request = await adminClient(api, process.env.TBOX_RELEASE_ADMIN_USER, process.env.TBOX_RELEASE_ADMIN_PASSWORD)
  const { applications } = await request('/applications').finally(() => request('/session', 'DELETE'))
  for (const { id, version } of apps) {
    const app = applications.find((item) => item.appId === id)
    const candidates = app?.releases.filter(({ release, status }) => process.argv.includes('--candidate')
      ? release.manifest.version === version && status === 'submitted'
      : release.releaseId === app.currentReleaseId) || []
    try {
      if (candidates.length !== 1) {
        throw new Error('未找到唯一匹配的版本')
      }
      const { release } = candidates[0]
      const { requests, denied } = await verifyWebAccess(OssApplicationArtifacts, origin, host, id, release.runtime)
      console.info(`${id} ${release.manifest.version} · 摘要通过 · 跨域可读 ${requests - denied.length}/${requests}`)
      if (denied.length) {
        console.error('跨域未通过', denied.join('、'))
        process.exitCode = 1
      }
    } catch (error) {
      console.error(id, error.message)
      process.exitCode = 1
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await run()
}
