import type { CategoryGroup } from '@t-box/ledger-contracts'
import type { EntityManager } from 'typeorm'
import { invalid } from '@t-box/server-foundation/errors'

// Frozen migration mapping. Future changes belong in a new extension or administration.
const groups = [
  ['expense-food', 'expense', '吃喝餐饮', ['餐饮', '买菜', '水果', '咖啡茶饮']],
  ['expense-home', 'expense', '居家生活', ['居家', '房租', '水费', '电费', '燃气费', '物业管理', '家政维修', '通讯网络']],
  ['expense-travel', 'expense', '交通出行', ['交通', '停车', '加油费', '充电费', '车辆保养', '旅行住宿']],
  ['expense-shopping', 'expense', '购物消费', ['购物', '衣鞋配饰', '美容理发', '母婴用品', '宠物用品']],
  ['expense-leisure', 'expense', '休闲学习', ['娱乐', '运动健身', '教育培训', '书报杂志', '充值', '充会员']],
  ['expense-health', 'expense', '医疗保险', ['医疗', '商业保险']],
  ['expense-loan', 'expense', '贷款还款', ['房贷', '贷款']],
  ['expense-other', 'expense', '人情其他', ['人情礼金', '其他支出']],
  ['income-work', 'income', '工作收入', ['工资', '奖金', '加班费', '提成佣金']],
  ['income-business', 'income', '副业经营', ['兼职劳务', '经营收入', '稿费', '授课收入', '版权许可', '闲置转卖']],
  ['income-assets', 'income', '资产收益', ['存款利息', '投资分红', '租金收入']],
  ['income-benefits', 'income', '补贴礼金', ['住房补贴', '交通补贴', '餐费补贴', '养老金', '红包礼金', '家庭资助', '奖学金', '竞赛奖金']],
  ['income-other', 'income', '其他收入', ['保险赔付', '其他收入']],
] as const

export const categoryHierarchy = {
  id: 'ledger-category-hierarchy-v1',
  tables: [
    `CREATE TABLE ledger_category_groups (
      id varchar(36) NOT NULL PRIMARY KEY,
      type varchar(7) NOT NULL,
      label varchar(40) NOT NULL,
      sort_order int NOT NULL DEFAULT 0,
      UNIQUE KEY uq_group_label (type,label)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE ledger_category_group_links (
      scope varchar(8) NOT NULL,
      subject_id varchar(36) NOT NULL,
      group_id varchar(36) NOT NULL,
      PRIMARY KEY (scope,subject_id),
      KEY idx_group (group_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ],
  statements: [
    { sql: 'UPDATE ledger_category_catalog SET revision=revision+1 WHERE id=1' },
    ...groups.flatMap(([id, type, label, labels], index) => [
      { sql: 'INSERT INTO ledger_category_groups(id,type,label,sort_order) VALUES(?,?,?,?)', parameters: [id, type, label, index] },
      { sql: `INSERT INTO ledger_category_group_links(scope,subject_id,group_id)
        SELECT 'preset',id,? FROM ledger_category_presets WHERE type=? AND label IN (${labels.map(() => '?').join(',')})`, parameters: [id, type, ...labels] },
      { sql: `INSERT INTO ledger_category_group_links(scope,subject_id,group_id)
        SELECT 'category',id,? FROM bill_categories WHERE type=? AND label IN (${labels.map(() => '?').join(',')})`, parameters: [id, type, ...labels] },
    ]),
    { sql: 'UPDATE ledgers SET revision=revision+1' },
  ],
}

export async function categoryGroups(db: EntityManager): Promise<CategoryGroup[]> {
  return db.createQueryBuilder().select('id,type,label,sort_order AS sortOrder').from('ledger_category_groups', 'g').orderBy('sort_order').addOrderBy('id').getRawMany()
}

export async function setCategoryGroup(db: EntityManager, scope: 'preset' | 'category', subject: string, type: string, group: unknown) {
  if (group === undefined) {
    return
  }
  if (group !== null && typeof group !== 'string') {
    invalid('groupId', '请选择有效的大类')
  }
  const id = group || `${type}-other`
  const found = await db.createQueryBuilder().select('id').from('ledger_category_groups', 'g').where('id=:id AND type=:type', { id, type }).getRawOne()
  if (!found) {
    invalid('groupId', '请选择相同收支类型的大类')
  }
  await db.createQueryBuilder().insert().into('ledger_category_group_links').values({ scope, subject_id: subject, group_id: id }).orUpdate(['group_id'], ['scope', 'subject_id']).execute()
}

export async function bookCategoryGroups(db: EntityManager, book: string) {
  return db.createQueryBuilder().select('c.id,COALESCE(l.group_id,p.group_id,CONCAT(c.type,\'-other\')) AS groupId,g.label AS groupLabel,g.sort_order AS groupSortOrder').from('bill_categories', 'c').leftJoin('ledger_category_group_links', 'l', 'l.scope=\'category\' AND l.subject_id=c.id').leftJoin('ledger_category_group_links', 'p', 'p.scope=\'preset\' AND p.subject_id=c.preset_id').leftJoin('ledger_category_groups', 'g', 'g.id=COALESCE(l.group_id,p.group_id,CONCAT(c.type,\'-other\'))').where('c.ledger_id=:book', { book }).getRawMany<{ id: string, groupId: string, groupLabel: string, groupSortOrder: number }>()
}
