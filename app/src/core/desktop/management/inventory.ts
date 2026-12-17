import type { AppWindow } from '../windows/windowWorkspace'
import { computed } from 'vue'
import { appCatalog, isInstalled } from '../../app-runtime/catalog'
import { isDiscoverable } from '../../app-runtime/entryPoints'
import { applications, runningApplication } from '../../applications'
import { dockStatus } from '../../dock/status'
import { tasks } from '../../tasks/manager'

export function useApplicationInventory(source: () => readonly AppWindow[], active: () => string | undefined) {
  return computed(() => {
    const windows = [...source()].sort((a, b) => b.order - a.order)
    return applications.value.flatMap((app) => {
      const instances = windows.filter((item) => item.appId === app.id)
      const jobs = tasks.rows.filter((row) => row.owner.appId === app.id)
      if (!instances.length && !jobs.length && !(isInstalled(app.id) && isDiscoverable(app.id))) {
        return []
      }
      const entry = appCatalog.entries.find((row) => row.release.appId === app.id)
      const installation = entry?.installation
      return [{
        app,
        jobs,
        status: dockStatus(instances),
        grants: installation?.status === 'active' ? installation.grants : undefined,
        windows: instances.map((item) => ({
          item,
          title: item.title || (instances.length > 1 ? `${app.name} · 窗口 ${item.id}` : app.name),
          state: item.display === 'minimized' ? '已最小化' : item.key === active() ? '当前窗口' : '后台',
          version: runningApplication(app.id, item.key)?.version,
        })),
      }]
    }).sort((a, b) => (b.windows[0]?.item.order ?? 0) - (a.windows[0]?.item.order ?? 0) || b.jobs.length - a.jobs.length)
  })
}
