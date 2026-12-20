/**
 * 界面基础样式（随组件内联注入，不依赖静态 CSS 请求）。
 * 所有选择器都限定在 `war-` 前缀下，避免覆盖 DSH 原生控件；
 * 颜色只引用 DSH 的 `--dsw-*` 变量，不写 body、html 或 :root 等全局规则。
 */

export const STYLE_PREFIX = 'war-'
export const STYLE_SCOPE = 'workspace-auto-review'

export const UI_STYLES = `
.war-permission{position:relative;display:inline-flex;align-items:center;min-width:0}
.war-trigger{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:240px;height:28px;padding:0 4px 0 12px;border:none;border-radius:6px;outline:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;cursor:pointer}
.war-trigger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.war-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-brand-primary)}
.war-trigger:disabled{color:var(--dsw-alias-state-idle-primary);cursor:default;opacity:.72}
.war-trigger-icon{display:inline-flex;flex:0 0 auto}
.war-trigger-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.war-chevron{display:inline-flex;flex:0 0 auto;color:var(--dsw-alias-label-secondary);transition:transform 120ms ease}
.war-chevron.is-open{transform:rotate(180deg)}
.war-menu-backdrop{position:fixed;inset:0;z-index:9999}
.war-menu{position:fixed;z-index:10000;box-sizing:border-box;max-width:min(340px,calc(100vw - 16px));max-height:min(400px,60vh);overflow:auto;padding:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 12px 32px color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent);font:inherit}
.war-menu:focus{outline:none}
.war-menu-item{display:flex;align-items:flex-start;width:100%;gap:8px;box-sizing:border-box;padding:8px 8px;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:18px;text-align:left;cursor:pointer}
.war-menu-item:hover,.war-menu-item:focus-visible{background:var(--dsw-alias-bg-layer-2)}
.war-menu-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.war-menu-item.is-selected{background:var(--dsw-alias-bg-layer-2)}
.war-menu-glyph{display:inline-flex;align-items:center;justify-content:center;width:18px;height:20px;flex:0 0 18px;color:var(--dsw-alias-label-secondary)}
.war-menu-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.war-menu-title{display:flex;align-items:center;gap:5px;min-width:0}
.war-menu-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.war-badge{flex:none;color:var(--dsw-alias-label-secondary);font-size:8px;line-height:10px;font-weight:500;letter-spacing:.2px}
.war-menu-desc{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:17px;overflow-wrap:anywhere}
.war-menu-check{flex:none;color:var(--dsw-alias-brand-primary);font-size:13px}
.war-menu-state{padding:10px 8px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.war-menu-error{color:var(--dsw-alias-state-error-primary)}
.war-menu-retry{margin-top:6px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.war-toast{position:fixed;z-index:10001;left:50%;bottom:86px;transform:translateX(-50%);max-width:min(460px,calc(100vw - 32px));box-sizing:border-box;padding:8px 12px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:19px;box-shadow:0 8px 24px color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent);overflow-wrap:anywhere}
.war-backdrop{position:fixed;inset:0;z-index:10002;display:flex;align-items:center;justify-content:center;padding:24px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 72%,transparent);backdrop-filter:blur(3px)}
.war-modal{width:min(460px,100%);box-sizing:border-box;max-height:calc(100dvh - 48px);overflow:auto;padding:20px 22px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 20px 52px color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent);font:inherit}
.war-modal:focus{outline:none}
.war-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px}
.war-modal-head .war-modal-title{margin:0;min-width:0}
.war-modal-title{margin:0 0 10px;font-size:17px;line-height:25px;font-weight:600}
.war-modal-desc{margin:0 0 18px;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:22px;overflow-wrap:anywhere}
.war-checkbox{display:flex;align-items:flex-start;gap:8px;margin-bottom:20px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;cursor:pointer}
.war-checkbox input{width:15px;height:15px;margin:2px 0 0;accent-color:var(--dsw-alias-brand-primary)}
.war-modal-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.war-btn{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:0 14px;border-radius:8px;border:1px solid transparent;font:inherit;font-size:13px;font-weight:500;line-height:20px;cursor:pointer}
.war-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.war-btn:disabled{opacity:.5;cursor:default}
.war-btn-primary{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.war-btn-secondary{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l1)}
.war-btn-ghost{background:transparent;color:var(--dsw-alias-label-secondary)}
.war-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.war-btn-danger{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-bg-base)}
`
