<script setup lang="ts">
import { applicationModules } from '../../applications/registry'
import { appCatalog, isInstalled } from './catalog'
import { hostShellCompatible } from './compatibility'

function canMountHost(appId: string, module: typeof applicationModules[number]) {
  return isInstalled(appId) && hostShellCompatible(appCatalog.entries.find((entry) => entry.release.appId === appId), module)
}
</script>

<template>
  <template v-for="module in applicationModules" :key="module.manifest.id">
    <component
      :is="module.host"
      v-if="module.host && canMountHost(module.manifest.id, module)"
    />
  </template>
</template>
