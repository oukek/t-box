<script setup lang="ts">
import { appInfo } from '@t-box/app-shell-sdk'
import { AppIcon } from '@t-box/ui-kit'
</script>

<template>
  <div class="profile-about">
    <span class="profile-about-icon"><AppIcon
      name="apps"
      :size="26"
    /></span>
    <h3>{{ appInfo.name }}</h3>
    <p class="profile-english-name" lang="en">{{ appInfo.englishName }}</p>
    <p>{{ appInfo.description }}</p>
    <span class="profile-version">版本 {{ appInfo.version }}</span>
    <p><a
      href="https://tboxos.cn/privacy.html"
      target="_blank"
      rel="noopener noreferrer"
    >隐私政策</a> · <a
      href="https://tboxos.cn/support.html"
      target="_blank"
      rel="noopener noreferrer"
    >使用支持</a></p>
  </div>
</template>

<style scoped>
.profile-about .profile-english-name {
  margin: 4px 0 12px;
  font-size: 13px;
  letter-spacing: 0.04em;
  color: var(--muted, #708276);
}
</style>
