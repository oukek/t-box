<script setup lang="ts">
import { iconSizeOptions } from '@t-box/app-contracts'
import { appInfo, backFromApplication, identity, navigation, openAccountSettings, openApplicationSettings, openDevicePermissions, openProfile, openShortcuts, openSystemVersion, preferences, setPreference, tabLabel } from '@t-box/app-shell-sdk'
import { legalDocuments } from '@t-box/shared'
import { AppIcon, SheetSelect, UserAvatar, useXlosWindowDialog } from '@t-box/ui-kit'
import ApplicationHeader from '@t-box/ui-kit/ApplicationHeader.vue'
import PolicyLinks from '@t-box/ui-kit/PolicyLinks.vue'
import { watch } from 'vue'
import AccountSettingsPage from './AccountSettingsPage.vue'
import SettingsAboutDialog from './SettingsAboutDialog.vue'
import WallpaperSettings from './WallpaperSettings.vue'

const props = defineProps<{ page?: string }>()
const dialog = useXlosWindowDialog({ SettingsAboutDialog })
watch(() => props.page, () => void dialog.getSingle('SettingsAboutDialog').close())
function showAbout() {
  void dialog.getSingle('SettingsAboutDialog').show({}, { title: `关于 ${appInfo.name}`, animName: 'fade-down' })
}
function sizeKeydown(event: KeyboardEvent) {
  const keys = [
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Home',
    'End',
  ]
  if (!keys.includes(event.key)) {
    return
  }
  event.preventDefault()
  const current = iconSizeOptions.findIndex(
    (option) => option.value === preferences.iconSize,
  )
  const index =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? iconSizeOptions.length - 1
        : (current +
          (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) +
          iconSizeOptions.length) %
          iconSizeOptions.length
  setPreference('iconSize', iconSizeOptions[index]!.value)
  const buttons = (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')
  buttons[index]?.focus()
}
</script>

<template>
  <div class="settings-frame">
    <div class="settings-layout">
      <aside class="settings-sidebar">
        <nav aria-label="设置导航">
          <button :aria-current="page !== 'account' ? 'page' : undefined" @click="openProfile"><AppIcon name="image" :size="17" />桌面与外观</button>
          <button
            :aria-current="page === 'account' ? 'page' : undefined"
            aria-label="查看账号信息与安全设置"
            @click="openAccountSettings"
          ><AppIcon name="lock" :size="17" />账号设置</button>
        </nav>
        <PolicyLinks :documents="legalDocuments" />
      </aside>
      <AccountSettingsPage v-if="page === 'account'" />
      <section
        v-else
        class="profile-page"
        aria-label="设置"
      >
        <ApplicationHeader
          application-root
          title="设置"
          :back-label="tabLabel(navigation.backTo)"
          @back="backFromApplication"
        />
        <h1 class="settings-wide-title">桌面与外观</h1>
        <button
          class="settings-identity"
          aria-label="查看账号信息与安全设置"
          @click="openAccountSettings"
        >
          <UserAvatar :src="identity.user?.avatarUrl" :size="64" />
          <span class="settings-identity-copy">
            <strong>{{ identity.user?.nickname }}</strong>
            <small>已登录</small>
            <span>个人信息与账号安全</span>
          </span>
          <AppIcon name="right" :size="18" />
        </button>
        <div class="settings-sections">
          <div class="settings-group">
            <WallpaperSettings />
            <h2>桌面显示</h2>
            <div v-if="appInfo.canConfigureAssistant" class="settings-icon-size">
              <h3>AI 对话位置</h3>
              <SheetSelect
                :model-value="preferences.assistantPlacement || 'floating'"
                label="AI 对话位置"
                :options="[{ value: 'floating', label: '浮动按钮（默认）' }, { value: 'left', label: '吸附左侧' }, { value: 'right', label: '吸附右侧' }]"
                @update:model-value="setPreference('assistantPlacement', $event)"
              />
            </div>
            <div class="settings-icon-size">
              <h3>图标大小</h3>
              <div
                class="settings-icon-options"
                role="radiogroup"
                aria-label="桌面图标大小"
                @keydown="sizeKeydown"
              >
                <button
                  v-for="option in iconSizeOptions"
                  :key="option.value"
                  class="settings-icon-option"
                  :class="{ selected: preferences.iconSize === option.value }"
                  role="radio"
                  :aria-checked="preferences.iconSize === option.value"
                  :tabindex="preferences.iconSize === option.value ? 0 : -1"
                  @click="setPreference('iconSize', option.value)"
                >
                  <span
                    class="settings-icon-preview"
                    :style="{
                      '--preview-size': `${option.pixels / 4}px`,
                    }"
                    aria-hidden="true"
                  >
                    <i v-for="index in 6" :key="index" />
                  </span>
                  <strong>{{ option.label }}</strong>
                  <small>{{ option.description }}</small>
                </button>
              </div>
              <p class="settings-icon-hint">图标大小固定，每行数量随屏幕宽度自动调整。</p>
            </div>
            <p class="settings-device-note">按账号保存，在当前设备生效。</p>
          </div>
          <div class="settings-group">
            <h2>系统集成</h2>
            <div class="profile-menu">
              <button class="profile-action" @click="openApplicationSettings">
                <span class="profile-action-icon"><AppIcon name="apps" :size="20" /></span><span>应用设置<small>查看运行中应用的设置入口</small></span><AppIcon name="right" :size="17" />
              </button>
              <button
                v-if="appInfo.hasDevicePermissions"
                class="profile-action"
                @click="openDevicePermissions"
              ><span class="profile-action-icon"><AppIcon name="settings" :size="20" /></span><span>设备权限<small>管理系统权限与应用授权</small></span><AppIcon name="right" :size="17" /></button>
              <button
                v-if="appInfo.hasShortcuts || appInfo.hasQuickCenter"
                class="profile-action"
                @click="openShortcuts"
              ><span class="profile-action-icon"><AppIcon name="apps" :size="20" /></span><span>{{ appInfo.hasQuickCenter ? '菜单栏与快捷键' : '快捷指令' }}<small>{{ appInfo.hasQuickCenter ? '登录时启动、菜单栏内容与全局快捷键' : '配置系统快捷动作' }}</small></span><AppIcon name="right" :size="17" /></button>
            </div>
          </div>
          <div class="settings-group">
            <h2>关于</h2>
            <div class="profile-menu">
              <button class="profile-action" @click="openSystemVersion">
                <span class="profile-action-icon"><AppIcon name="settings" :size="20" /></span>
                <span>系统版本<small>查看运行版本与检查更新</small></span>
                <span class="profile-version">v{{ appInfo.version }}</span>
                <AppIcon name="right" :size="17" />
              </button>
              <button class="profile-action" @click="showAbout">
                <span class="profile-action-icon"><AppIcon
                  name="info"
                  :size="20"
                /></span>
                <span>关于 {{ appInfo.name }}<small>应用信息</small></span>
                <AppIcon name="right" :size="17" />
              </button>
            </div>
          </div>
        </div>
        <PolicyLinks :documents="legalDocuments" />
      </section>
    </div>
  </div>
</template>
