<script setup lang="ts">
import { Modal } from '@t-box/ui-kit'
import { watch } from 'vue'
import { navigation } from '../../core/navigation'
import { identity } from '../../core/session'
import { quotaAccess } from './quota-access'
import WalletPage from './WalletPage.vue'

watch([() => navigation.screen, () => navigation.application?.appId], () => {
  quotaAccess.open = false
})
watch(() => identity.user?.id, () => {
  quotaAccess.open = false
})
</script>

<template>
  <Modal
    :open="quotaAccess.open"
    title="我的额度"
    class="quota-wallet-dialog"
    @close="quotaAccess.open = false"
  >
    <WalletPage v-if="quotaAccess.open && identity.user" embedded />
  </Modal>
</template>

<style>
.quota-wallet-dialog {
  width: min(960px, calc(100% - 24px));
}
.quota-wallet-dialog .wallet-page {
  padding: 0;
}
</style>
