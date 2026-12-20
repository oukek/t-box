import { defineApiErrors } from '@t-box/errors'

export const BoardError = defineApiErrors({
  BOARD_INVALID: { statusCode: 400, message: '画板格式有误，无法打开' },
  BOARD_LIMIT: { statusCode: 413, message: '画板过大，请分成多张或减少图片' },
  BOARD_MISSING: { statusCode: 404, message: '找不到这张画板或版本' },
  BOARD_CONFLICT: { statusCode: 409, message: '画板已在其他窗口更改，请保存副本或重新打开' },
  BOARD_ACCESS: { statusCode: 403, message: '画板访问权限已变化，请重新打开' },
  BOARD_FORMAT: { statusCode: 400, message: '图形结构有误，请检查节点和连线' },
  BOARD_GENERATION: { statusCode: 422, message: '没有得到可编辑的图，请简化描述后重试' },
  BOARD_PENDING: { statusCode: 409, message: '图形还在生成，请稍后查看' },
  BOARD_UNAVAILABLE: { statusCode: 403, message: '暂时无法使用此功能' },
})
