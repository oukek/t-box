// Published migration data: append future additions in a new extension.
const presets = [
  ['expense', '水果', 'grocery'],
  ['expense', '充值', 'wallet'],
  ['expense', '充会员', 'bonus'],
  ['expense', '房贷', 'housing'],
  ['expense', '贷款', 'bank'],
] as const

export const everydayCategoryPresets = {
  id: 'ledger-everyday-category-presets-v1',
  tables: [],
  statements: [
    // Shared lock order with book creation and preset administration.
    { sql: 'UPDATE ledger_category_catalog SET revision=revision+1 WHERE id=1' },
    {
      sql: `INSERT INTO ledger_category_presets(id,type,label,icon,sort_order)
        VALUES ${presets.map(() => '(UUID(),?,?,?,?)').join(',')}
        ON DUPLICATE KEY UPDATE id=ledger_category_presets.id`,
      parameters: presets.flatMap(([type, label, icon], index) => [type, label, icon, index + 53]),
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
