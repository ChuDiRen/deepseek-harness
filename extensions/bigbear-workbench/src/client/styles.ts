/** Workbench panel styles. Scoped under dsh-workbench-* class names. */

const STYLE_ID = 'dsh-workbench-styles'

const CSS_TEXT = String.raw`
.dsh-workbench-root{display:flex;flex-direction:column;gap:16px;height:100%;overflow-y:auto;padding:16px 20px 32px;font-family:var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary)}
.dsh-workbench-header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
.dsh-workbench-title{font-size:20px;font-weight:600;line-height:28px}
.dsh-workbench-subtitle{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:18px}
.dsh-workbench-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dsh-workbench-select{height:30px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:inherit;font-family:inherit;font-size:13px}
.dsh-workbench-btn{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:inherit;font-family:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap;transition:background .15s ease,border-color .15s ease}
.dsh-workbench-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-workbench-btn:disabled{opacity:.45;cursor:default}
.dsh-workbench-btn.primary{background:var(--dsw-alias-state-business-primary);border-color:transparent;color:#fff}
.dsh-workbench-btn.primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 88%,#000)}
.dsh-workbench-btn.danger{color:var(--dsw-alias-state-error,#e5484d)}
.dsh-workbench-env{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-workbench-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);font-size:11px;line-height:16px}
.dsh-workbench-badge.ok{color:#2ba471;border-color:color-mix(in srgb,#2ba471 45%,transparent);background:color-mix(in srgb,#2ba471 10%,transparent)}
.dsh-workbench-badge.warn{color:#e5981a;border-color:color-mix(in srgb,#e5981a 45%,transparent);background:color-mix(in srgb,#e5981a 10%,transparent)}
.dsh-workbench-badge.bad{color:#e5484d;border-color:color-mix(in srgb,#e5484d 45%,transparent);background:color-mix(in srgb,#e5484d 10%,transparent)}
.dsh-workbench-badge.live::before{content:"";width:6px;height:6px;border-radius:999px;background:currentColor;animation:dsh-workbench-pulse 1.2s ease-in-out infinite}
@keyframes dsh-workbench-pulse{0%,100%{opacity:1}50%{opacity:.25}}
.dsh-workbench-section{display:flex;flex-direction:column;gap:10px}
.dsh-workbench-section-title{font-size:15px;font-weight:600;line-height:22px}
.dsh-workbench-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.dsh-workbench-card{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2);transition:border-color .15s ease,box-shadow .15s ease}
.dsh-workbench-card:hover{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,var(--dsw-alias-border-l2));box-shadow:0 4px 16px color-mix(in srgb,#000 8%,transparent)}
.dsh-workbench-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dsh-workbench-card-name{font-weight:600;font-size:14px}
.dsh-workbench-card-sub{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
/* PatternFly-style vertical stepper: icon rail + connector line + body column */
.dsh-workbench-steps{display:flex;flex-direction:column}
.dsh-workbench-stepr{display:flex;gap:10px}
.dsh-workbench-steprail{display:flex;flex-direction:column;align-items:center;flex:none;width:18px}
.dsh-workbench-stepicon{display:flex;flex:none;width:18px;height:18px;align-items:center;justify-content:center;border-radius:999px;font-size:11px;font-weight:600}
.dsh-workbench-stepicon.done{background:#2ba471;color:#fff}
.dsh-workbench-stepicon.failed{background:#e5484d;color:#fff}
.dsh-workbench-stepicon.running{border:2px solid color-mix(in srgb,var(--dsw-alias-state-business-primary,#4b7bff) 35%,transparent);border-top-color:var(--dsw-alias-state-business-primary,#4b7bff);animation:dsh-workbench-spin .8s linear infinite}
.dsh-workbench-stepicon.pending{border:1.5px solid var(--dsw-alias-border-l2);background:transparent}
@keyframes dsh-workbench-spin{to{transform:rotate(360deg)}}
.dsh-workbench-connector{flex:1;width:2px;min-height:10px;margin:2px 0;background:var(--dsw-alias-border-l2);border-radius:2px}
.dsh-workbench-connector.done{background:#2ba471}
.dsh-workbench-stepbody{display:flex;align-items:baseline;gap:8px;min-width:0;padding:0 0 12px;font-size:13px;line-height:18px}
.dsh-workbench-stepr:last-child .dsh-workbench-stepbody{padding-bottom:2px}
.dsh-workbench-step-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-workbench-stepr.current .dsh-workbench-step-name{font-weight:600;color:var(--dsw-alias-state-business-primary)}
.dsh-workbench-step-status{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px}
.dsh-workbench-step-note{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px}
.dsh-workbench-next{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-workbench-actions{display:flex;flex-wrap:wrap;gap:8px}
.dsh-workbench-message{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word}
.dsh-workbench-tablewrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
.dsh-workbench-table{width:100%;min-width:520px;border-collapse:collapse;font-size:13px}
.dsh-workbench-table th{text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary);padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);white-space:nowrap}
.dsh-workbench-table td{padding:7px 10px;border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 55%,transparent);vertical-align:top}
.dsh-workbench-link{color:var(--dsw-alias-state-business-primary);cursor:pointer;text-decoration:none}
.dsh-workbench-link:hover{text-decoration:underline}
.dsh-workbench-runbar{display:inline-flex;width:72px;height:6px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,var(--dsw-alias-border-l2) 60%,transparent);vertical-align:middle;margin-right:8px}
.dsh-workbench-runbar span{height:100%}
.dsh-workbench-runbar .p{background:#2ba471}
.dsh-workbench-runbar .f{background:#e5484d}
.dsh-workbench-runbar .r{background:transparent}
.dsh-workbench-jobbar{display:inline-flex;width:120px;height:6px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,var(--dsw-alias-border-l2) 60%,transparent);vertical-align:middle;margin-right:8px}
.dsh-workbench-jobbar span{height:100%;background:var(--dsw-alias-state-business-primary,#4b7bff)}
.dsh-workbench-empty{padding:14px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;color:var(--dsw-alias-label-secondary);font-size:13px;text-align:center}
.dsh-workbench-guide{display:flex;flex-direction:column;gap:10px;padding:20px;border:1px dashed var(--dsw-alias-border-l2);border-radius:14px;text-align:center;align-items:center}
.dsh-workbench-guide-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dsh-workbench-guide-steps{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin:0;padding:0;list-style:none;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-workbench-guide-steps li{display:flex;align-items:center;gap:6px}
.dsh-workbench-guide-steps li+li::before{content:"→";color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.dsh-workbench-guide-num{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dsh-workbench-overview{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dsh-workbench-overview .dsh-workbench-badge{font-variant-numeric:tabular-nums}
.dsh-workbench-stepbtn{appearance:none;border:0;background:transparent;padding:0;font:inherit;color:inherit;text-align:left;cursor:default;display:inline-flex;align-items:baseline;gap:8px;min-width:0;flex:1}
.dsh-workbench-stepbtn.has-detail{cursor:pointer}
.dsh-workbench-stepbtn.has-detail:hover .dsh-workbench-step-name{text-decoration:underline;text-underline-offset:2px}
.dsh-workbench-stepdetail{margin:2px 0 10px;padding:8px 10px;border-left:2px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dsh-workbench-stepdetail b{color:var(--dsw-alias-label-primary);font-weight:600}
.dsh-workbench-stepdetail code{font-family:var(--dsw-font-mono,monospace);font-size:11px;background:var(--dsw-alias-bg-layer-3, transparent);border-radius:4px;padding:1px 4px}
.dsh-workbench-subhead{font-size:13px;font-weight:600;color:var(--dsw-alias-label-secondary);margin-top:6px}
.dsh-workbench-error{padding:10px 14px;border:1px solid color-mix(in srgb,#e5484d 40%,transparent);border-radius:10px;color:#e5484d;font-size:13px;white-space:pre-wrap;word-break:break-word}
.dsh-workbench-skeleton{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.dsh-workbench-skcard{display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px}
.dsh-workbench-skline{height:12px;border-radius:6px;background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-border-l2) 45%,transparent) 25%,color-mix(in srgb,var(--dsw-alias-border-l2) 20%,transparent) 45%,color-mix(in srgb,var(--dsw-alias-border-l2) 45%,transparent) 65%);background-size:200% 100%;animation:dsh-workbench-shimmer 1.4s ease-in-out infinite}
.dsh-workbench-skline.w60{width:60%}
.dsh-workbench-skline.w80{width:80%}
.dsh-workbench-skline.tall{height:18px}
@keyframes dsh-workbench-shimmer{to{background-position:-200% 0}}
@media (max-width:640px){.dsh-workbench-root{padding:12px}.dsh-workbench-grid{grid-template-columns:1fr}.dsh-workbench-table th:nth-child(4),.dsh-workbench-table td:nth-child(4){display:none}}
.dsh-workbench-tabs{display:flex;gap:4px;margin:14px 0 4px;border-bottom:1px solid var(--dsw-alias-border-l2);overflow-x:auto;scrollbar-width:none}
.dsh-workbench-tab{appearance:none;border:0;background:transparent;padding:8px 14px;font-family:var(--dsw-font-family,system-ui);font-size:14px;color:var(--dsw-alias-label-secondary);cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;white-space:nowrap}
.dsh-workbench-tab:hover{color:var(--dsw-alias-label-primary)}
.dsh-workbench-tab.active{color:var(--dsw-alias-state-business-primary);font-weight:600;border-bottom-color:var(--dsw-alias-state-business-primary)}
.dsh-workbench-report-overlay{position:fixed;inset:0;z-index:1000;background:var(--dsw-alias-bg-base, #fff);display:flex;flex-direction:column}
.dsh-workbench-report-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dsh-workbench-report-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-workbench-report-frame{flex:1;border:0;width:100%;height:100%;background:#fff}
`

/** Install the stylesheet once and return its disposer. */
export function installStyles(): () => void {
  const existing = document.getElementById(STYLE_ID)
  if (existing !== null) existing.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS_TEXT
  document.head.append(style)
  return () => style.remove()
}
