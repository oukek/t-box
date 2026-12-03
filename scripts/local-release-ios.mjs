const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/

export function iosReleaseStep(ios, version) {
  if (ios === undefined) {
    return null
  }
  if (!ios || typeof ios !== 'object' || Array.isArray(ios) ||
    typeof ios.version !== 'string' || !versionPattern.test(ios.version) || ios.version !== version ||
    !Number.isSafeInteger(ios.buildNumber) || ios.buildNumber < 1 || typeof ios.upload !== 'boolean') {
    throw new Error('ios 需要匹配 release-versions.json 的 version、正整数 buildNumber 和布尔值 upload')
  }
  return {
    key: 'ios',
    kind: 'ios',
    version: ios.version,
    buildNumber: ios.buildNumber,
    upload: ios.upload,
    label: `iOS ${ios.version} (${ios.buildNumber}) · ${ios.upload ? '打包并上传 App Store Connect' : '打包 IPA'}`,
    workflow: 'ios-release.yml',
    inputs: { build_number: String(ios.buildNumber), upload: String(ios.upload) },
  }
}

// Keep used numbers across batches, including uploads whose final response was lost.
export function iosBuildHistory(state) {
  const history = { ...state?.iosBuilds }
  if (state?.ios && state.runs?.ios?.dispatched) {
    history[state.ios.version] = Math.max(history[state.ios.version] || 0, state.ios.buildNumber)
  }
  return history
}

export function assertNewIosBuild(ios, state) {
  if (ios && ios.buildNumber <= (iosBuildHistory(state)[ios.version] || 0)) {
    throw new Error('此 iOS 构建号已派发过，请核对 App Store Connect 并递增 ios.buildNumber；跟踪原运行请续跑，不要重新上传同一构建号')
  }
}
