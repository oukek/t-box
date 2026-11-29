// Published migration data: append future additions in a new extension.
const presets = [
  ['expense', '买菜', 'food'],
  ['expense', '咖啡茶饮', 'food'],
  ['expense', '房租', 'housing'],
  ['expense', '水费', 'water'],
  ['expense', '电费', 'electricity'],
  ['expense', '燃气费', 'gas'],
  ['expense', '物业管理', 'housing'],
  ['expense', '家政维修', 'housing'],
  ['expense', '通讯网络', 'housing'],
  ['expense', '停车', 'transport'],
  ['expense', '加油费', 'fuel'],
  ['expense', '充电费', 'charging'],
  ['expense', '车辆保养', 'transport'],
  ['expense', '运动健身', 'health'],
  ['expense', '商业保险', 'health'],
  ['expense', '衣鞋配饰', 'shopping'],
  ['expense', '美容理发', 'shopping'],
  ['expense', '宠物用品', 'shopping'],
  ['expense', '母婴用品', 'shopping'],
  ['expense', '教育培训', 'file'],
  ['expense', '书报杂志', 'file'],
  ['expense', '旅行住宿', 'entertainment'],
  ['expense', '人情礼金', 'bonus'],
  ['income', '兼职劳务', 'salary'],
  ['income', '加班费', 'salary'],
  ['income', '提成佣金', 'salary'],
  ['income', '经营收入', 'salary'],
  ['income', '稿费', 'salary'],
  ['income', '授课收入', 'salary'],
  ['income', '存款利息', 'wallet'],
  ['income', '投资分红', 'wallet'],
  ['income', '租金收入', 'wallet'],
  ['income', '闲置转卖', 'wallet'],
  ['income', '版权许可', 'wallet'],
  ['income', '红包礼金', 'bonus'],
  ['income', '奖学金', 'bonus'],
  ['income', '竞赛奖金', 'bonus'],
  ['income', '家庭资助', 'bonus'],
  ['income', '住房补贴', 'housing'],
  ['income', '交通补贴', 'transport'],
  ['income', '餐费补贴', 'food'],
  ['income', '保险赔付', 'health'],
  ['income', '养老金', 'clock'],
] as const

export const additionalCategoryPresets = {
  id: 'ledger-additional-category-presets-v1',
  tables: [],
  statements: [
    // Book creation and preset administration acquire this lock first too.
    { sql: 'UPDATE ledger_category_catalog SET revision=revision+1 WHERE id=1' },
    {
      sql: `INSERT INTO ledger_category_presets(id,type,label,icon,sort_order)
        VALUES ${presets.map(() => '(UUID(),?,?,?,?)').join(',')}
        ON DUPLICATE KEY UPDATE id=ledger_category_presets.id`,
      parameters: presets.flatMap(([type, label, icon], index) => [type, label, icon, index + 10]),
    },
    {
      sql: `INSERT INTO bill_categories(id,ledger_id,type,label,icon,is_default,sort_order,active,preset_id)
        SELECT UUID(),b.id,p.type,p.label,p.icon,1,p.sort_order,p.active,p.id
        FROM ledgers b CROSS JOIN ledger_category_presets p
        WHERE (p.type,p.label) IN (${presets.map(() => '(?,?)').join(',')})
          AND NOT EXISTS (SELECT 1 FROM bill_categories c WHERE c.ledger_id=b.id
            AND (c.preset_id=p.id OR (c.type=p.type AND c.label=p.label)))`,
      parameters: presets.flatMap(([type, label]) => [type, label]),
    },
    { sql: 'UPDATE ledgers SET revision=revision+1' },
  ],
}
