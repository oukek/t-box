import {
  CommonErrorCode,
  defineApiErrors,
} from '@t-box/errors'

const apiErrors = defineApiErrors({
  CAPTURE_TRANSLATION_PENDING: {
    statusCode: 409,
    message: '翻译仍在处理中，请稍后重试',
  },
  CAPTURE_TRANSLATION_UNCONFIRMED: {
    statusCode: 409,
    message: '暂时无法取回本次译文，未重复提交翻译',
  },
  CAPTURE_TRANSLATION_FAILED: {
    statusCode: 502,
    message: '未能完成翻译，请检查文字后重试',
  },
  IMAGE_REFERENCE_REQUIRED: {
    statusCode: 400,
    message: '只能编辑本会话附加或生成的图片，请先附加所需图片',
  },
})

export const ErrorCode = Object.freeze({ ...CommonErrorCode, ...apiErrors })
