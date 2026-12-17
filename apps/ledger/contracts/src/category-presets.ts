export interface CategoryGroup {
  id: string
  type: 'income' | 'expense'
  label: string
  sortOrder: number
}

export interface CategoryPreset {
  groupId?: string
  groupLabel?: string
  id: string
  type: 'income' | 'expense'
  label: string
  icon: string
  active: boolean
  sortOrder: number
  revision: number
  updatedAt: string
}

export const ledgerCategoryIcons = [
  { value: 'food', label: '餐饮' },
  { value: 'transport', label: '交通' },
  { value: 'shopping', label: '购物' },
  { value: 'housing', label: '居家' },
  { value: 'entertainment', label: '娱乐' },
  { value: 'health', label: '医疗' },
  { value: 'expenseOut', label: '其他支出' },
  { value: 'salary', label: '工资' },
  { value: 'bonus', label: '奖金' },
  { value: 'incomeIn', label: '其他收入' },
  { value: 'grocery', label: '买菜' },
  { value: 'coffee', label: '咖啡茶饮' },
  { value: 'rentKey', label: '房租' },
  { value: 'water', label: '水费' },
  { value: 'electricity', label: '电费' },
  { value: 'gas', label: '燃气费' },
  { value: 'property', label: '物业管理' },
  { value: 'repair', label: '家政维修' },
  { value: 'connection', label: '通讯网络' },
  { value: 'parking', label: '停车' },
  { value: 'fuel', label: '加油费' },
  { value: 'charging', label: '充电费' },
  { value: 'carCare', label: '车辆保养' },
  { value: 'dumbbell', label: '运动健身' },
  { value: 'shield', label: '商业保险' },
  { value: 'shirt', label: '衣鞋配饰' },
  { value: 'scissors', label: '美容理发' },
  { value: 'paw', label: '宠物用品' },
  { value: 'bottle', label: '母婴用品' },
  { value: 'board', label: '教育培训' },
  { value: 'book', label: '书报杂志' },
  { value: 'suitcase', label: '旅行住宿' },
  { value: 'giftEnvelope', label: '人情礼金' },
  { value: 'apron', label: '兼职劳务' },
  { value: 'overtime', label: '加班费' },
  { value: 'percent', label: '提成佣金' },
  { value: 'shop', label: '经营收入' },
  { value: 'nib', label: '稿费' },
  { value: 'lecture', label: '授课收入' },
  { value: 'bank', label: '存款利息' },
  { value: 'pie', label: '投资分红' },
  { value: 'rentIncome', label: '租金收入' },
  { value: 'tag', label: '闲置转卖' },
  { value: 'copyright', label: '版权许可' },
  { value: 'redPacket', label: '红包礼金' },
  { value: 'cap', label: '奖学金' },
  { value: 'trophy', label: '竞赛奖金' },
  { value: 'family', label: '家庭资助' },
  { value: 'homePlus', label: '住房补贴' },
  { value: 'ticket', label: '交通补贴' },
  { value: 'bowl', label: '餐费补贴' },
  { value: 'umbrella', label: '保险赔付' },
  { value: 'pension', label: '养老金' },
  { value: 'wallet', label: '钱包' },
  { value: 'clock', label: '时间' },
  { value: 'file', label: '文件' },
  { value: 'other', label: '其他' },
]
