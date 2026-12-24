import { UI_STYLES } from '../../ui/styles.js'

/**
 * 审批历史作用域样式：选择器全部以 .war- 开头，颜色只引用 DSH 的 --dsw-* 变量。
 * 通过 React 的 <StyleSheet> 随组件注入/卸载，不写全局元素规则或静态样式请求。
 */
export const APPROVALS_STYLES = `
.war-history-trigger{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;margin-left:2px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:20px;cursor:pointer}
.war-history-trigger:hover:not(:disabled),.war-history-trigger[aria-expanded="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.war-history-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.war-history-trigger:disabled{opacity:.55;cursor:default}
.war-history-trigger-label{white-space:nowrap}
.war-history-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 4px;border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:10px;font-variant-numeric:tabular-nums}
.war-history-dialog{width:min(720px,100%);display:flex;flex-direction:column;overflow:hidden;padding:18px 20px}
.war-history-dialog:focus{outline:none}
.war-history-dialog .war-modal-head{flex:0 0 auto;margin-bottom:8px}
.war-history-dialog .war-modal-head .war-modal-title{margin:0}
.war-history-dialog-toolbar{display:flex;align-items:center;gap:12px;flex:0 0 auto;margin-bottom:6px;min-height:24px}
.war-history-dialog-body{min-height:0;flex:1 1 auto;overflow:auto;padding:1px}
.war-history-dialog .war-modal-actions{flex:0 0 auto;margin-top:14px}
.war-history-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:0 0 auto}
.war-icon-button{flex:0 0 auto;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:20px;line-height:20px;cursor:pointer}
.war-icon-button:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.war-icon-button:focus-visible,.war-history-link:focus-visible,.war-history-row-open:focus-visible,.war-history-filter:focus-visible,.war-history-search:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.war-history-link{padding:2px 0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.war-history-link:hover{color:var(--dsw-alias-label-primary);text-decoration:underline}
.war-history-rows{display:flex;flex-direction:column;gap:6px;min-height:0;overflow:auto;padding:1px}
.war-history-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px 10px;width:100%;box-sizing:border-box;padding:10px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
.war-history-row-open{grid-column:1;grid-row:1;display:block;width:100%;min-width:0;box-sizing:border-box;padding:0;border:none;border-radius:4px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.war-history-row-open:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.war-history-row:hover,.war-history-row.is-selected{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
.war-history-row-top{display:flex;align-items:center;flex-wrap:wrap;gap:7px;min-width:0;min-height:24px}
.war-history-row-body{grid-column:1 / -1;grid-row:2;display:flex;flex-direction:column;gap:2px;min-width:0}
.war-history-row-sub{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:3px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.war-history-row-summary{display:block;margin-top:1px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;white-space:normal;overflow-wrap:anywhere}
.war-history-row-usage{grid-column:2;grid-row:1;align-self:center;justify-self:end;max-width:60%;margin:0}
.war-history-row-usage.is-unavailable{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;white-space:nowrap}
.war-history-tool{font-size:13px;font-weight:600;line-height:19px;overflow-wrap:anywhere}
.war-history-time{display:inline-flex;align-items:center;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin-left:auto;font-variant-numeric:tabular-nums}
.war-history-badge{display:inline-flex;align-items:center;min-height:20px;padding:0 7px;border-radius:10px;font-size:11px;line-height:18px;font-weight:600;white-space:nowrap;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.war-history-badge.is-success{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent)}
.war-history-badge.is-error{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.war-history-badge.is-warn{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent)}
.war-history-compact{display:flex;flex-direction:column;gap:10px;overflow:auto;min-height:0}
.war-history-detail-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.war-history-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 16px;margin:0;min-width:0}
.war-history-facts>div{min-width:0}
.war-history-facts>div:nth-child(3){grid-column:1 / -1}
.war-history-facts dt{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px}
.war-history-facts dd{margin:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.war-history-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere}
.war-history-quote{margin:0;padding:9px 11px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:0 7px 7px 0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}
.war-history-quote strong{font-weight:600}
.war-history-summary{margin:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}
.war-history-summary.is-error{color:var(--dsw-alias-state-error-primary)}
.war-history-muted{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px;overflow-wrap:anywhere}
.war-history-empty,.war-history-view-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;min-height:130px;padding:22px 16px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:21px}
.war-history-empty p{margin:0}
.war-history-empty strong{color:var(--dsw-alias-label-primary);font-size:14px}
.war-history-view{display:flex;flex-direction:column;gap:14px;box-sizing:border-box;width:100%;height:100%;max-height:100%;min-width:0;min-height:0;overflow:hidden;padding:20px 22px calc(var(--dsh-composer-height, 152px) + 16px);color:var(--dsw-alias-label-primary);font:inherit}
.war-history-view *{box-sizing:border-box}
.war-history-view-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 18px;flex:0 0 auto;min-width:0}
.war-history-view-heading{min-width:0}
.war-history-view-head h2{margin:0 0 4px;font-size:18px;line-height:26px;font-weight:600}
.war-history-session-usage{flex:0 0 auto;align-self:center}
.war-history-session-usage.is-unavailable{color:var(--dsw-alias-label-secondary);font-size:12px}
.war-history-target-missing{margin:0;padding:8px 12px;border:1px dashed var(--dsw-alias-state-warn-primary);border-radius:8px;color:var(--dsw-alias-state-warn-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.war-usage-anchor{position:relative;display:inline-flex;min-width:0;max-width:100%;flex:0 0 auto}
.war-usage-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:2px 8px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer}
.war-usage-pill:hover,.war-usage-pill[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.war-usage-pill[aria-expanded="true"]{position:relative;z-index:10052}
.war-usage-pill:focus-visible,.war-history-usage-toggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.war-usage-pill svg{width:14px;height:14px;flex:none}
.war-usage-reading{min-width:0;overflow:hidden;text-overflow:ellipsis}
.war-usage-sep{margin:0 6px;color:var(--dsw-alias-separator-primary)}
.war-usage-backdrop{position:fixed;inset:0;z-index:10050;background:transparent}
.war-usage-popup{position:fixed;z-index:10051;width:min(300px,calc(100vw - 16px));box-sizing:border-box;padding:12px 14px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 12px 32px color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums}
.war-usage-popup.is-inline{position:absolute;z-index:10051;top:calc(100% + 6px);left:auto;right:0}
.war-usage-popup-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:9px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.war-usage-popup-title{display:inline-flex;align-items:center;gap:6px;font-size:13px;line-height:20px;font-weight:600}
.war-usage-popup-title svg{width:14px;height:14px;flex:none}
.war-usage-popup-rows{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px 14px;margin:10px 0 0}
.war-usage-popup-rows dt{margin:0;color:var(--dsw-alias-label-secondary);font-weight:400}
.war-usage-popup-rows dd{margin:0;text-align:right;color:var(--dsw-alias-label-primary);white-space:nowrap}
.war-history-workspace{display:grid;grid-template-columns:minmax(260px,0.85fr) minmax(0,1.4fr);grid-template-rows:minmax(0,1fr);align-items:stretch;gap:14px;min-height:0;flex:1 1 auto;overflow:hidden}
.war-history-pane-list,.war-history-pane-detail{min-height:0;min-width:0;display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.war-history-pane-list{overflow:hidden}
.war-history-pane-list .war-history-rows{flex:1 1 auto;min-height:0;overscroll-behavior:contain}
.war-history-pane-detail{overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
.war-history-pane-detail:focus{outline:none}
.war-history-pane-detail.is-empty{align-items:center;justify-content:center}
.war-history-toolbar{display:flex;flex-direction:column;gap:8px;flex:0 0 auto}
.war-history-filters{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.war-history-filter{min-height:26px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:18px;cursor:pointer;white-space:nowrap}
.war-history-filter:hover,.war-history-filter.is-active{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.war-history-search{width:100%;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px}
.war-history-mobile-back{display:none}
.war-history-full{display:block;flex:0 0 auto;min-width:0}
.war-history-full>*{margin-top:0;margin-bottom:12px}
.war-history-full>:last-child{margin-bottom:0}
.war-history-full-head{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.war-history-full.has-stages-float .war-history-full-head{max-width:calc(100% - clamp(200px,36%,232px) - 16px)}
.war-history-full-tool{display:flex;flex-direction:column;gap:1px;min-width:0}
.war-history-full-tool strong{font-size:15px;line-height:21px;overflow-wrap:anywhere}
.war-history-full.has-stages-float .war-history-facts{max-width:calc(100% - clamp(200px,36%,232px) - 16px)}
.war-history-full>.war-history-rule{display:flow-root;clear:both;overflow:hidden;box-sizing:border-box;width:auto;height:1px;background:var(--dsw-alias-border-l1)}
.war-history-full>.war-history-section{display:block;clear:both;border-top:none;padding-top:0}
.war-history-full>.war-history-section>*+*{margin-top:7px}
.war-history-full .war-history-reason{display:block}
.war-history-full .war-history-reason>*+*{margin-top:3px}
.war-history-full .war-history-args{display:block}
.war-history-full .war-history-args-head+.war-history-code{margin-top:6px}
.war-history-full .war-history-code{overflow:auto;max-height:420px}
.war-history-full>.war-history-stages-float{float:right;width:clamp(200px,36%,232px);max-width:48%;box-sizing:border-box;margin:0 0 14px 16px;padding:10px 12px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-base)}
.war-history-section{display:flex;flex-direction:column;gap:7px;padding-top:11px;border-top:1px solid var(--dsw-alias-border-l1);min-width:0}
.war-history-section h4{margin:0;font-size:13px;line-height:20px;font-weight:600}
.war-history-section p{margin:0;font-size:13px;line-height:21px;overflow-wrap:anywhere}
.war-history-section p strong{font-weight:600}
.war-history-field-line{margin:0;font-size:13px;line-height:21px;overflow-wrap:anywhere}
.war-history-field-line strong{font-weight:600}
.war-history-label{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px;font-weight:600}
.war-history-reason{display:flex;flex-direction:column;gap:3px}
.war-history-reason p{white-space:pre-wrap}
.war-history-model{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;line-height:21px;overflow-wrap:anywhere}
.war-history-evidence{display:flex;flex-direction:column;gap:5px;min-width:0}
.war-history-config{display:flex;flex-direction:column;gap:6px;min-width:0}
.war-history-subheading{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px;font-weight:600}
.war-history-config-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 16px;margin:0;min-width:0}
.war-history-config-grid>div{min-width:0}
.war-history-config-grid dt{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px}
.war-history-config-grid dd{margin:0;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.war-history-args{display:flex;flex-direction:column;gap:6px;min-width:0}
.war-history-args-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.war-history-code{margin:0;max-height:240px;overflow:auto;padding:10px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
.war-history-widget-card{min-width:0;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base);padding:11px 12px}
.war-history-widget-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px}
.war-history-widget-title{margin:0;color:var(--dsw-alias-label-primary);font-size:12px;line-height:19px;font-weight:600}
.war-history-value-list{margin:0;min-width:0}
.war-history-value-row{display:grid;grid-template-columns:minmax(110px,min(34%,210px)) minmax(0,1fr);gap:10px;align-items:start;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.war-history-value-row:first-child{border-top:none}
.war-history-value-row>dt{margin:0;min-width:0;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:20px;font-weight:600;overflow-wrap:anywhere}
.war-history-value-row>dd{margin:0;min-width:0;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.war-history-value-list.is-nested{margin-top:4px;padding-left:10px;border-left:2px solid var(--dsw-alias-border-l1)}
.war-history-value-list.is-nested .war-history-value-row{grid-template-columns:minmax(64px,min(32%,150px)) minmax(0,1fr);padding:4px 0;border-top-color:color-mix(in srgb,var(--dsw-alias-border-l1) 72%,transparent)}
.war-history-value-text{white-space:pre-wrap;overflow-wrap:anywhere;user-select:text}
.war-history-value-literal{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:var(--dsw-alias-label-primary);user-select:text}
.war-history-value-empty{color:var(--dsw-alias-label-secondary);font-size:12px;font-style:italic}
.war-history-value-root{min-width:0}
.war-history-raw-value{margin:0;width:100%;border:none;padding:0;background:transparent}
.war-history-attempt-card .war-history-diagnostic-grid{margin:0}
.war-history-diagnostic-wide{grid-column:1 / -1}
.war-history-diagnostics{padding:0}
.war-history-diagnostics>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:19px;font-weight:600;cursor:pointer}
.war-history-diagnostics>summary::after{content:'▾';flex:none;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1;transition:transform .12s ease}
.war-history-diagnostics:not([open])>summary::after{transform:rotate(-90deg)}
.war-history-diagnostics>summary:hover{background:var(--dsw-alias-bg-layer-2);border-radius:9px}
.war-history-diagnostics[open]>summary{border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:9px 9px 0 0}
.war-history-diagnostics-body{display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px}
.war-history-attempt-card{min-width:0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);padding:10px 11px}
.war-history-attempt-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.war-history-attempt-title{color:var(--dsw-alias-label-primary);font-size:12px;line-height:19px;font-weight:600}
.war-history-attempt-outcome{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px}
.war-history-diagnostic-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px 14px;margin:0;min-width:0}
.war-history-diagnostic-grid>div{min-width:0}
.war-history-diagnostic-grid dt{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px}
.war-history-diagnostic-grid dd{margin:2px 0 0;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.war-history-diagnostic-chips{display:flex;flex-wrap:wrap;gap:5px}
.war-history-diagnostic-chip{display:inline-flex;align-items:center;min-height:20px;padding:0 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:11px;line-height:18px}
.war-history-diagnostic-tools{display:flex;flex-direction:column;gap:4px;min-width:0}
.war-history-diagnostic-tool{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:18px;overflow-wrap:anywhere}
.war-history-stages{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.war-history-stages li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px}
.war-history-stages time{flex:0 0 auto;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.war-history-stages-float h4{margin:0 0 4px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;font-weight:600}
.war-history-stages-float .war-history-stages li{padding:3px 0;font-size:12px;line-height:18px}
.war-history-usage-line{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;min-width:0;line-height:24px}
.war-history-usage-toggle{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;padding:0;border:none;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:19px;cursor:pointer}
.war-history-usage-toggle:hover{color:var(--dsw-alias-label-primary)}
.war-history-usage-chevron{display:inline-block;font-size:11px;line-height:1;transition:transform .12s ease}
.war-history-usage-chevron.is-open{transform:rotate(180deg)}
.war-history-usage-rounds{margin:0;padding-left:22px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:19px}
.war-history-usage-rounds li{margin:4px 0;padding-left:2px;overflow-wrap:anywhere}
.war-history-round-index{font-weight:600}
.war-history-round-label{color:var(--dsw-alias-label-secondary)}
.war-history-round-value{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.war-history-round-sep{color:var(--dsw-alias-separator-primary)}
.war-history-record-id{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:17px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}
@media (max-width:820px){
  .war-history-view{padding:14px 14px calc(var(--dsh-composer-height, 152px) + 12px)}
  .war-history-workspace{grid-template-columns:minmax(0,1fr)}
  .war-history-workspace .war-history-pane-detail{display:none}
  .war-history-workspace.is-detail-open .war-history-pane-list{display:none}
  .war-history-workspace.is-detail-open .war-history-pane-detail{display:flex}
  .war-history-mobile-back{display:inline-flex;align-self:flex-start}
  .war-history-full>.war-history-stages-float{float:none;width:100%;max-width:none;margin:0 0 12px}
  .war-history-full.has-stages-float .war-history-full-head{max-width:100%}
  .war-history-full.has-stages-float .war-history-facts{max-width:100%}
}
`

/** 样式总文本：基础件样式 + 审批历史样式；由顶层组件经 StyleSheet 注入。 */
export const APPROVALS_STYLE_SHEET = `${UI_STYLES}\n${APPROVALS_STYLES}`
