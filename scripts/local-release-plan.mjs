import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { applicationChoice, discoverApplications } from './application-builds.mjs'
import { command } from './local-release-github.mjs'
import { iosReleaseStep } from './local-release-ios.mjs'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const statePath = resolve(root, command('git', ['-C', root, 'rev-parse', '--git-path', 'tbox-local-release.json']))
export const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
export function planKey(plan) {
  // Keep existing receipts valid, but invalidate a confirmation when switching to a preview.
  return createHash('sha256').update(JSON.stringify([plan.branch, plan.ui, plan.deployApi, plan.notes, Object.entries(plan.applications), ...(Array.isArray(plan.appsAfterApi) ? ['appsAfterApi', plan.appsAfterApi] : plan.appsAfterApi ? ['appsAfterApi'] : []), ...(plan.deployAdmin ? ['deployAdmin'] : []), ...(plan.uiAfterApi ? [true] : []), ...(plan.macosCore ? [{ macosCore: plan.macosCore }] : []), ...(plan.ios ? [{ ios: plan.ios }] : []), ...(plan.previewOnly ? ['previewOnly'] : [])])).digest('hex')
}

export function assertReleaseSource(plan) {
  if (plan.previewOnly) {
    throw new Error('当前目录仅供预览，请从发布清单指定的独立目录执行。')
  }
}

export function releaseState() {
  return existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null
}

export function statePlanKey(state) {
  if (state?.planKey || !state?.sha) {
    return state?.planKey
  }
  return planKey(JSON.parse(command('git', ['-C', root, 'show', state.sha + ':release-plan.json'])))
}

export function completedPlan(state, key) {
  if (state?.complete && statePlanKey(state) === key) {
    return { sha: state.sha, at: state.completedAt }
  }
  return state?.completedPlans?.[key]
}

// A confirmed batch can drop an undispatched iOS build without submitting a
// new commit. Reconstruct the approved plan first to reject any other changes.
export function skipPendingIos(state, plan, steps) {
  if (!state?.pushed || !state.approved || state.complete || !state.ios || plan.ios !== undefined ||
    state.runs?.ios || state.progress?.['build-ios'] || !steps.length ||
    steps.some((step) => step.kind === 'ios' || !state.runs?.[step.key]?.done)) {
    throw new Error('只能在其他构建已核准、iOS 尚未派发时，移除计划中的 ios 并跳过该项')
  }
  const previousPlanKey = statePlanKey(state)
  if (planKey({ ...plan, ios: state.ios }) !== previousPlanKey) {
    throw new Error('跳过 iOS 时不能同时改变其他发布项、版本或说明')
  }
  const { ios, ...remaining } = state
  return {
    ...remaining,
    planKey: planKey(plan),
    skippedIos: { ...ios, previousPlanKey, skippedAt: new Date().toISOString() },
  }
}

// Only literal top-level fields count. Nested actions also contain IDs.
export function manifestVersions(source, id) {
  const file = ts.createSourceFile('manifest.ts', source, ts.ScriptTarget.Latest)
  const versions = []
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
      !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      continue
    }
    for (const declaration of statement.declarationList.declarations) {
      let value = declaration.initializer
      while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value))) {
        value = value.expression
      }
      if (!value || !ts.isObjectLiteralExpression(value)) {
        continue
      }
      const literal = (name) => {
        const fields = value.properties.filter((p) => ts.isPropertyAssignment(p) && p.name.text === name)
        return fields.length === 1 && ts.isStringLiteral(fields[0].initializer) ? fields[0].initializer.text : undefined
      }
      if (literal('id') === id) {
        versions.push(literal('version'))
      }
    }
  }
  return versions
}

export async function loadPlan() {
  const plan = JSON.parse(readFileSync(resolve(root, 'release-plan.json'), 'utf8'))
  if (plan.previewOnly !== undefined && typeof plan.previewOnly !== 'boolean') {
    throw new Error('release-plan.json 的 previewOnly 必须是布尔值')
  }
  const apps = await discoverApplications(root)
  if (typeof plan.branch !== 'string' || !plan.branch || typeof plan.deployApi !== 'boolean' || (plan.deployAdmin !== undefined && typeof plan.deployAdmin !== 'boolean') || typeof plan.notes !== 'string' || !plan.notes.trim() || plan.notes.length > 1000 || !plan.applications || Array.isArray(plan.applications) || typeof plan.applications !== 'object') {
    throw new Error('请检查 release-plan.json 的分支、应用、部署开关和更新说明')
  }
  const selectedAfterApi = Array.isArray(plan.appsAfterApi) && plan.appsAfterApi.every((id) => Object.hasOwn(plan.applications, id) && apps.some((app) => app.appId === id))
  if (plan.appsAfterApi !== undefined && ((!selectedAfterApi && typeof plan.appsAfterApi !== 'boolean') || (plan.appsAfterApi && !plan.deployApi))) {
    throw new Error('appsAfterApi 需要同时启用后端部署')
  }
  if (plan.uiAfterApi !== undefined && (typeof plan.uiAfterApi !== 'boolean' || (plan.uiAfterApi && (!plan.deployApi || !plan.ui)))) {
    throw new Error('uiAfterApi 需要同时启用 UI 和后端部署')
  }
  const versions = JSON.parse(readFileSync(resolve(root, 'release-versions.json'), 'utf8'))
  if (plan.macosCore !== undefined && (!plan.ui || typeof plan.macosCore !== 'string' || !versionPattern.test(plan.macosCore) || plan.macosCore !== versions.macos.core)) {
    throw new Error('macosCore 必须匹配 release-versions.json，且同时指定新的 UI 版本进行整包发布')
  }
  const steps = []
  const ios = iosReleaseStep(plan.ios, versions.ios)
  if (ios) {
    steps.push(ios)
  }
  const targets = []
  for (const [id, version] of Object.entries(plan.applications)) {
    if (typeof version !== 'string' || !versionPattern.test(version)) {
      throw new Error('版本格式错误：' + id)
    }
    if (!/^[a-z][a-z0-9-]*$/.test(id)) {
      throw new Error('未知的应用 ID')
    }
    const folder = id === 'profile' ? 'settings' : id
    const versions = []
    for (const path of globSync(resolve(root, 'apps', folder, 'contracts/src/**/*.ts'))) {
      versions.push(...manifestVersions(readFileSync(path, 'utf8'), id))
    }
    if (versions.length !== 1 || version !== versions[0]) {
      throw new Error(id + ' 的发版清单与源码 manifest.version 不一致')
    }
    const app = apps.find((a) => a.appId === id)
    if (app) {
      steps.push({ key: id, kind: 'app', id, version, label: '构建 ' + app.title + ' ' + version, workflow: 'application-release.yml', inputs: { application: applicationChoice(app) } })
    } else if (!['profile', 'market'].includes(id) || !plan.deployApi || !plan.ui) {
      throw new Error('未知应用，或内置应用缺少 API 与 UI 部署：' + id)
    }
    targets.push({ id, version, runtime: app ? 'web' : 'shell', receipt: app ? null : id + '-' + version })
  }
  if (plan.deployApi) {
    steps.push({ key: 'api', kind: 'api', label: '部署生产 API（PM2）', workflow: 'api-pm2.yml', inputs: { start_services: 'true' } })
  }
  if (plan.deployAdmin) {
    steps.push({ key: 'admin', kind: 'admin', label: '部署管理后台', workflow: 'admin-oss.yml', inputs: {} })
  }
  if (plan.ui !== null) {
    if (plan.ui !== JSON.parse(readFileSync(resolve(root, 'release-versions.json'), 'utf8')).ui) {
      throw new Error('计划的 UI 版本必须匹配 release-versions.json')
    }
    steps.push({ key: 'ui', kind: 'ui', label: plan.macosCore ? `构建 Mac 整包 ${plan.macosCore} · 主界面 ${plan.ui}` : '构建共享 UI ' + plan.ui, workflow: plan.macosCore ? 'desktop-release.yml' : 'web-oss.yml', inputs: {} })
  }
  if (!steps.length) {
    throw new Error('没有要发布的组件')
  }
  return { plan, steps, targets }
}

// Include transitive workspace packages bundled into this application's Web build.
export function appInputsChanged(id, changed) {
  const sources = new Map()
  for (const file of globSync(['apps/*/*/package.json', 'packages/*/package.json', 'shared/package.json'], { cwd: root })) {
    const pkg = JSON.parse(readFileSync(resolve(root, file), 'utf8'))
    sources.set(pkg.name, { file, deps: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }) })
  }
  const directories = new Set(['apps/' + id + '/'])
  const visited = new Set()
  function visit(pkg) {
    if (!pkg || visited.has(pkg.file)) {
      return
    }
    visited.add(pkg.file)
    directories.add(pkg.file.slice(0, -'package.json'.length))
    for (const dep of pkg.deps) {
      visit(sources.get(dep))
    }
  }
  visit([...sources.values()].find((pkg) => pkg.file === 'apps/' + id + '/web/package.json'))
  return changed.some((path) => [...directories].some((dir) => path.startsWith(dir)) ||
    !/^(?:api\/|apps\/|docs\/|scripts\/(?:local-release|release-dashboard\/)|release-plan\.json$|[^/]+\.md$)/.test(path))
}
