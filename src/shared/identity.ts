/**
 * 包身份与 DSH 键空间的唯一事实来源。
 * manifest、Host/Client 注册、配置行、历史存储与投影都从这些常量取键，
 * 其他模块不得另写字符串字面量或外部别名。
 */

export const PACKAGE_NAME = '@vergilgao/dsh-auto-review-enhanced'
export const PLUGIN_ROW_ID = 'workspace-auto-review'
export const PRESET_KEY = 'auto-review-enhanced-workspace'

// `plugins.row.config` 槽位与配置表单按“包名#行 ID”定位本插件的配置行。
export const CONFIG_KEY = `${PACKAGE_NAME}#${PLUGIN_ROW_ID}`

export const HISTORY_DOMAIN_NAME = 'dsh_auto_review_enhanced_history'
export const HISTORY_PROJECTION_KEY = 'workspaceAutoReviewHistory'
export const HISTORY_VIEW_ID = 'workspace-auto-review-approvals'
export const LOCALE_NAMESPACE = 'workspaceAutoReview'
