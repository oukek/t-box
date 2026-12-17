<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import { DialogRequestView, provideDialogRequests } from '@t-box/ui-kit/dialog'
import { watch } from 'vue'
import QuotaAccessDialog from '../../../features/billing/QuotaAccessDialog.vue'
import MemoryConfirmationDialog from '../../../features/chat/MemoryConfirmationDialog.vue'
import IncomingShareDialog from '../../app-runtime/IncomingShareDialog.vue'
import WorkspaceTools from '../../app-runtime/WorkspaceTools.vue'
import { cameraPermissionHelp } from '../../native-runtime/camera-permission'
import CameraPermissionDialog from '../../native-runtime/CameraPermissionDialog.vue'
import DeviceConsentDialog from '../../native-runtime/DeviceConsentDialog.vue'
import DevicePermissionsPage from '../../native-runtime/DevicePermissionsPage.vue'
import NativeDownloadDialog from '../../native-runtime/NativeDownloadDialog.vue'
import { navigation, permissionsDialog } from '../../navigation'
import { isNativeIos } from '../../platform'
import { identity } from '../../session'
import SystemContextMenu from '../context-menu/SystemContextMenu.vue'
import { useContextMenu } from '../context-menu/useContextMenu'

const { requests, cancelAll } = provideDialogRequests('system')
const { closeMenu } = useContextMenu()
watch(() => identity.user?.id, cancelAll)
watch([() => identity.user?.id, () => navigation.screen, () => navigation.application?.appId, () => navigation.revision, () => navigation.assistantOpen], () => closeMenu())
watch([() => identity.user?.id, () => navigation.screen, () => navigation.application?.appId, () => navigation.revision], () => {
  cameraPermissionHelp.value = false
})
</script>

<template>
  <WorkspaceTools />
  <IncomingShareDialog />
  <DeviceConsentDialog />
  <NativeDownloadDialog />
  <QuotaAccessDialog v-if="!isNativeIos()" />
  <MemoryConfirmationDialog v-if="identity.user && !isNativeIos()" />
  <Modal
    :open="permissionsDialog.open"
    title="设备权限"
    @close="permissionsDialog.open = false"
  >
    <DevicePermissionsPage v-if="permissionsDialog.open" />
  </Modal>
  <CameraPermissionDialog v-if="cameraPermissionHelp" />
  <slot />
  <SystemContextMenu />
  <DialogRequestView
    v-for="request in requests"
    :key="request.state.uuid"
    :request="request"
  />
</template>
