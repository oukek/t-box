// Filter before pagination, unread counts and device fan-out. User-authored
// reminder text must not be interpreted as a platform promotion.
export const iosVisible = `(n.kind='reminder' OR (
  n.source_app_id NOT IN ('ai','assistant','billing','wallet','recharge')
  AND n.kind NOT REGEXP '^(ai|assistant|billing|wallet|recharge|quota|payment)([._-]|$)'
  AND NOT REGEXP_LIKE(CAST(n.content AS CHAR CHARACTER SET utf8mb4), '(^|[^a-zA-Z])AI([^a-zA-Z]|$)|充值|购买资源包|服务余额|我的额度|额度不足|智能助手', 'i')
))`
