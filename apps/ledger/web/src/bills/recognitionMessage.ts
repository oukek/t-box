// Never display provider, transport or SDK error messages, even with an older API.
export function recognitionMessage(cause: unknown, ios: boolean) {
  const { code } = (cause ?? {}) as { code?: string }
  switch (code) {
    case 'APPS_LEDGER_WEB_INTERNAL_IMAGE_READ_FAILED':
      return '无法读取图片，请检查尺寸或改用 JPEG、PNG、WebP 图片。'
    case 'RECOGNITION_PENDING':
      return '账单还在识别中，请稍后再试。'
    case 'RECOGNITION_INVALID':
      return '没有识别出明确的收支，请补充交易金额和用途，或手动记账。'
    case 'QUOTA_INSUFFICIENT':
    case 'BALANCE_INSUFFICIENT':
    case 'QUOTA_TASK_LIMIT':
      return ios ? '识别暂时不可用，请手动记账。' : '当前识别额度不足，请手动记账。'
    default:
      return '识别未完成，请稍后重试或手动记账。'
  }
}
