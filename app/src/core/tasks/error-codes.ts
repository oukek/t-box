import { defineInternalErrors } from '@t-box/errors'

export const ErrorCode = defineInternalErrors('APP_TASKS', {
  DOWNLOAD_OFFSET_MISMATCH: '下载位置不匹配',
  DOWNLOAD_INVALID_METADATA: '文件信息异常',
  DOWNLOAD_INCOMPLETE: '下载内容不完整',
  DOWNLOAD_RUNNER_MISSING: '下载任务缺少执行器',
  UPLOAD_FILE_MISMATCH: '文件不匹配，请重新选择原文件',
  UPLOAD_OFFSET_MISMATCH: '上传位置不匹配，请重试',
  UPLOAD_PROGRESS_LOST: '服务器无法保留上传进度，请稍后重试',
})
