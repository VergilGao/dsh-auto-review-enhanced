/**
 * Client 功能组件的统一出口。
 * 组合入口只从这里取得 slot 组件，功能内部文件不因此互相依赖。
 */

export {
  ApprovalHistoryButton,
  type ApprovalHistoryButtonProps,
} from './approvals/approval-history-button.js'
export { HistoryDialog, type HistoryDialogProps } from './approvals/history-dialog.js'
export { HistoryView, type HistoryViewProps } from './approvals/history-view.js'
export {
  PermissionControl,
  type PermissionControlProps,
  type PermissionControlTrailingState,
} from './permission-preset/permission-control.js'
export { SettingsPage, type SettingsPageProps } from './settings/settings-page.js'
