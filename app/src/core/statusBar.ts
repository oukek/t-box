import { shallowReactive } from 'vue'

// Only accept opaque sRGB values from application frames.
export const windowStatusColors = shallowReactive(new Map<string, string>())
export const defaultStatusColor = '#f4f6f8'

export function needsLightContent(hex: string) {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722 < 0.179
}
