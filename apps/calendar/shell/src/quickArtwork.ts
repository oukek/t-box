import type { ApplicationManifest } from '@t-box/app-contracts'

export function calendarArtwork(date: Date, variant: ApplicationManifest['iconVariant']) {
  if (variant !== 'calendar') {
    return
  }
  return btoa(String.fromCharCode(...new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
      <rect width="64" height="64" rx="15" fill="white"/>
      <path d="M0 20V15A15 15 0 0 1 15 0H49A15 15 0 0 1 64 15V20Z" fill="#e8867d"/>
      <text x="32" y="14" font-size="11" fill="white" text-anchor="middle">日历</text>
      <text x="32" y="52" font-size="30" font-weight="500" fill="#29364c" text-anchor="middle">${date.getDate()}</text>
    </svg>`)))
}
