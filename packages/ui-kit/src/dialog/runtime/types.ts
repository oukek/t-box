import type { Component } from 'vue'

export type DialogScope = 'desktop' | 'window'

export interface DialogOptions {
  scope?: DialogScope
  props?: Record<string, unknown>
  title?: string
  position?: 'center' | 'right' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'menuBarRight'
  width?: string
  maxWidth?: string
  height?: string
  maxHeight?: string
  borderRadius?: string
  animName?: string
  maskAnimName?: string
  mask?: boolean
  maskBgColor?: string
  maskClose?: boolean
  onMaskClose?: () => boolean | void | Promise<boolean | void>
  hideClose?: boolean
}

export interface RegisteredDialog { component: Component, opts?: DialogOptions }
export type LocalDialogs = Record<string, Component | RegisteredDialog>
