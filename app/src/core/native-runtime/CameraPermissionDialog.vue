<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import { onMounted, ref } from 'vue'
import { cameraPermissionHelp, readCameraPermission, useCameraSettings } from './camera-permission'

const restricted = ref(false)
const { opening, settingsError, openSettings } = useCameraSettings()
function close() {
  cameraPermissionHelp.value = false
}
onMounted(async () => {
  restricted.value = await readCameraPermission() === 'restricted'
})

async function goToSettings() {
  if (await openSettings()) {
    close()
  }
}
</script>

<template>
  <Modal
    :open="cameraPermissionHelp"
    :busy="opening"
    title="需要相机权限"
    @close="close"
  >
    <p v-if="restricted">相机访问受系统限制。请检查屏幕使用时间或设备管理限制。</p>
    <p v-else>请在 iOS 设置中允许方舟使用相机，返回后再试一次拍照。</p>
    <p v-if="settingsError" role="alert">{{ settingsError }}</p>
    <template #footer>
      <button
        type="button"
        class="button button-secondary"
        :disabled="opening"
        @click="close"
      >关闭</button>
      <button
        type="button"
        class="button"
        :disabled="opening"
        @click="goToSettings"
      >打开系统设置</button>
    </template>
  </Modal>
</template>
