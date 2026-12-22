/**
 * 设置页作用域样式：只以 war- 前缀选择器注入，颜色引用 DSH 的 --dsw-* 变量，
 * 不包含全局元素选择器，也不请求额外静态样式文件。
 */
export const SETTINGS_STYLES = `
.war-settings{display:flex;flex-direction:column;gap:16px;max-width:760px;color:var(--dsw-alias-label-primary);font:inherit}
.war-settings *{box-sizing:border-box}
.war-settings-card{padding:16px 18px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.war-settings-card h3{margin:0 0 6px;font-size:15px;line-height:22px;font-weight:600}
.war-settings-desc{margin:0 0 14px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.war-settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 18px}
.war-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.war-field-wide{grid-column:1 / -1}
.war-field-label{color:var(--dsw-alias-label-primary);font-size:13px;line-height:19px;font-weight:500}
.war-field input,.war-field select{width:100%;min-width:0;height:34px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px}
.war-field input:focus,.war-field select:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.war-field input:disabled,.war-field select:disabled{opacity:.55;cursor:default}
.war-field input[aria-invalid="true"],.war-field select[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary)}
.war-field-help{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px}
.war-field-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:17px;overflow-wrap:anywhere}
.war-inline-note{margin:0 0 10px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.war-settings-grid+.war-inline-note{margin:12px 0 0}
.war-inline-error{margin:0 0 10px;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.war-settings-retry{min-height:28px;margin-top:6px;padding:0 10px;font-size:12px}
.war-conflict{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 14px;border:1px solid var(--dsw-alias-state-warn-primary);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:20px}
.war-conflict p{margin:0;flex:1 1 220px}
.war-settings-footer{display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap}
.war-status{margin:0 auto 0 0;font-size:13px;line-height:20px;overflow-wrap:anywhere}
.war-status-ok{color:var(--dsw-alias-state-success-primary)}
.war-status-error{color:var(--dsw-alias-state-error-primary)}
.war-status-info{color:var(--dsw-alias-label-secondary)}
.war-settings-empty{padding:16px 18px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;color:var(--dsw-alias-label-secondary);font-size:13px}
.war-settings-summary{margin:0}
@media (max-width:520px){.war-settings-grid{grid-template-columns:minmax(0,1fr)}}
`
