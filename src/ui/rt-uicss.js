// rt-uicss: The whole embedded stylesheet as uiCss() — Soft Studio design system (tokens + component rules mapped to the legacy probe DOM); injectStyles() in rt-boot.js concatenates tokens + font faces + uiCss().
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    function uiCss() {
      return [`
/* Soft Studio — component library ported from the finalized design system.
   Tokens (--xft-*) are injected in rt-boot.js; rules consume tokens only.
   No raw colours; host widgets use currentColor / color-mix exclusively. */

/* ---- 0. Host defence (verbatim shipped rules) + resets --------------- */
svg.xft-i,svg.xft-i *{fill:none!important;stroke:currentColor!important;stroke-width:2!important;stroke-linecap:round!important;stroke-linejoin:round!important;vector-effect:none!important}
svg.xft-i{width:1em;height:1em;flex:none;display:inline-block!important;vertical-align:-.125em;overflow:visible}
#xft-panel button,#xft-panel input,#xft-panel select,#xft-panel textarea,#xft-viewer button,#xft-viewer select{font-family:inherit !important}
#xft-panel [hidden],#xft-viewer [hidden],#xft-edge-btn[hidden],[class^="xft-"][hidden],[class*=" xft-"][hidden]{display:none!important}
#xft-panel *,#xft-panel *::before,#xft-panel *::after,#xft-viewer *,#xft-viewer *::before,#xft-viewer *::after,[class^="xft-"],[class*=" xft-"]{box-sizing:border-box}
.xft-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}

/* ---- 1. Motion keyframes (durations collapse under reduced motion) ---- */
@keyframes xft-pop{from{opacity:0;transform:scale(.97) translateY(-4px)}to{opacity:1;transform:none}}
@keyframes xft-out{to{opacity:0;transform:scale(.96)}}
@keyframes xft-drop{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@keyframes xft-reveal{from{opacity:0;transform:translateY(4px) scale(.985)}to{opacity:1;transform:none}}
@keyframes xft-fade{from{opacity:0}to{opacity:1}}
@keyframes xft-spin{to{transform:rotate(360deg)}}
@keyframes xft-shimmer{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
@keyframes xft-skel-pulse{0%,100%{background-color:hsl(var(--xft-c-skel))}50%{background-color:hsl(var(--xft-c-skel-hi))}}
@keyframes xft-dlslide{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes xft-caret{50%{opacity:0}}
@keyframes xftpulse{0%{outline-color:hsl(var(--xft-c-warning))}100%{outline-color:transparent}}

/* ---- 2. Panel surface + edge tab -------------------------------------- */
#xft-panel{position:fixed;top:0;right:0;bottom:0;width:min(var(--xft-size-panel),100vw);max-width:100vw;display:flex;flex-direction:column;background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));border-left:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-xl) 0 0 var(--xft-r-xl);box-shadow:var(--xft-elev-4);z-index:9999;font-family:var(--xft-font-ui);font-size:var(--xft-fs-xs);line-height:var(--xft-lh-body);-webkit-font-smoothing:antialiased;transform:translateX(100%);transition:transform var(--xft-dur-spring) var(--xft-ease-spring);overflow:hidden}
#xft-panel.xft-open{transform:translateX(0)}
#xft-edge-btn{position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:9998;display:inline-flex;align-items:center;justify-content:center;width:var(--xft-size-edge-w);height:var(--xft-size-edge-h);padding:0;border:1px solid hsl(var(--xft-c-line));border-right:0;border-radius:var(--xft-r-md) 0 0 var(--xft-r-md);background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text-2));font-family:var(--xft-font-ui);font-size:14px;line-height:1;box-shadow:var(--xft-elev-3);cursor:pointer;transition:background-color var(--xft-dur-fast) var(--xft-ease-out),color var(--xft-dur-fast) var(--xft-ease-out),opacity var(--xft-dur-base) var(--xft-ease-out),transform var(--xft-dur-base) var(--xft-ease-out)}
#xft-edge-btn:hover{background:hsl(var(--xft-c-accent-soft));color:hsl(var(--xft-c-accent));transform:translateY(-50%) translateX(-2px)}
#xft-edge-btn:focus-visible{outline:none;box-shadow:var(--xft-focus-soft)}
#xft-edge-btn.xft-edge-hidden{opacity:0;pointer-events:none;transform:translateY(-50%) translateX(8px)}
#xft-edge-btn .xft-i{width:16px;height:16px}

/* ---- 3. Header / title / status --------------------------------------- */
.xft-head{display:flex;align-items:center;gap:var(--xft-sp-4);min-height:52px;padding:var(--xft-sp-5) var(--xft-sp-6);border-bottom:1px solid hsl(var(--xft-c-line));background:hsl(var(--xft-c-surface-1));user-select:none;flex:none;min-width:0}
.xft-title{font-size:var(--xft-fs-sm);font-weight:var(--xft-fw-bold);letter-spacing:var(--xft-tr-tight);color:hsl(var(--xft-c-text));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-right:auto}
.xft-head>.xft-progress{display:inline-flex;align-items:center;gap:var(--xft-sp-2);font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-variant-numeric:tabular-nums;color:hsl(var(--xft-c-text-3));white-space:nowrap;margin-right:var(--xft-sp-1)}
.xft-head>.xft-progress .xft-text{font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);color:inherit}
.xft-head .xft-btn{height:var(--xft-size-md);padding:0 var(--xft-sp-5);border:1px solid transparent;border-radius:var(--xft-r-sm);background:transparent;color:hsl(var(--xft-c-text-2));box-shadow:none;font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);gap:var(--xft-sp-3);transform:none}
.xft-head .xft-btn:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));box-shadow:none}
.xft-head .xft-btn:active{transform:translateY(1px)}
.xft-head .xft-btn:focus-visible{outline:none;box-shadow:var(--xft-focus-soft)}
.xft-head .xft-btn.xft-btn-icon{width:var(--xft-size-md);padding:0}
.xft-head .xft-btn .xft-i{width:var(--xft-icon-sm);height:var(--xft-icon-sm)}
.xft-spinner{display:inline-block;flex:none;width:12px;height:12px;border:2px solid hsl(var(--xft-c-line));border-top-color:hsl(var(--xft-c-accent));border-radius:50%;animation:xft-spin var(--xft-dur-spin) linear var(--xft-anim-iter);vertical-align:-1px}
.xft-spinner[hidden],.xft-album-fail[hidden],.xft-album-count[hidden]{display:none!important}

/* ---- 4. Buttons -------------------------------------------------------- */
.xft-btn{--_h:var(--xft-size-md);display:inline-flex;align-items:center;justify-content:center;gap:var(--xft-sp-4);height:var(--_h);min-width:0;padding:0 var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));box-shadow:var(--xft-elev-1);font:inherit;font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-semibold);line-height:1;letter-spacing:var(--xft-tr-tight);white-space:nowrap;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;transition:transform var(--xft-dur-fast) var(--xft-ease-out),background-color var(--xft-dur-fast) var(--xft-ease-out),box-shadow var(--xft-dur-base) var(--xft-ease-out),color var(--xft-dur-fast) var(--xft-ease-out),border-color var(--xft-dur-fast) var(--xft-ease-out)}
.xft-btn svg.xft-i{width:var(--xft-icon-md);height:var(--xft-icon-md)}
.xft-btn:hover{background:hsl(var(--xft-c-surface-2));box-shadow:var(--xft-elev-2)}
.xft-btn:active{transform:translateY(1px) scale(.985);box-shadow:var(--xft-elev-1)}
.xft-btn:focus-visible{outline:none;box-shadow:var(--xft-focus-ring)}
.xft-btn:disabled{opacity:.45;cursor:default;pointer-events:none;box-shadow:none}
.xft-btn.xft-btn-icon{width:var(--_h);padding:0;aspect-ratio:1/1}
.xft-btn.xft-size-xs{--_h:var(--xft-size-xs);padding:0 var(--xft-sp-4);gap:var(--xft-sp-3);font-size:var(--xft-fs-2xs);border-radius:var(--xft-r-xs)}
.xft-btn.xft-size-xs svg.xft-i{width:var(--xft-icon-xs);height:var(--xft-icon-xs)}
.xft-btn.xft-size-sm{--_h:var(--xft-size-sm);padding:0 var(--xft-sp-5);font-size:var(--xft-fs-2xs);border-radius:var(--xft-r-sm)}
.xft-btn.xft-size-sm svg.xft-i{width:var(--xft-icon-sm);height:var(--xft-icon-sm)}
.xft-btn.xft-size-lg{--_h:var(--xft-size-lg);padding:0 var(--xft-sp-6);border-radius:var(--xft-r-md);font-size:var(--xft-fs-sm)}
.xft-btn.xft-size-xl{--_h:var(--xft-size-xl);padding:0 var(--xft-sp-8);border-radius:var(--xft-r-md);font-size:var(--xft-fs-sm)}
.xft-btn.xft-v-outline{background:transparent;border-color:hsl(var(--xft-c-line));color:hsl(var(--xft-c-text));box-shadow:none}
.xft-btn.xft-v-outline:hover{background:hsl(var(--xft-c-surface-2));border-color:hsl(var(--xft-c-line-strong));box-shadow:none}
.xft-btn.xft-v-ghost{background:transparent;border-color:transparent;color:hsl(var(--xft-c-text-2));box-shadow:none}
.xft-btn.xft-v-ghost:hover{background:hsl(var(--xft-c-surface-3));color:hsl(var(--xft-c-text));box-shadow:none}
.xft-btn.xft-v-primary{background:hsl(var(--xft-c-accent));color:hsl(var(--xft-c-on-accent));border-color:transparent;box-shadow:var(--xft-elev-accent)}
.xft-btn.xft-v-primary:hover{background:hsl(var(--xft-c-accent-hover));color:hsl(var(--xft-c-on-accent));box-shadow:var(--xft-elev-accent)}
.xft-btn.xft-v-destructive{background:hsl(var(--xft-c-destructive));color:hsl(var(--xft-c-on-destructive));border-color:transparent}
.xft-btn.xft-v-destructive:hover{background:hsl(var(--xft-c-destructive)/.9);color:hsl(var(--xft-c-on-destructive))}
.xft-btn.xft-v-inverse{background:hsl(var(--xft-c-on-scrim)/.14);color:hsl(var(--xft-c-on-scrim));border-color:hsl(var(--xft-c-on-scrim)/.2);box-shadow:none}
.xft-btn.xft-v-inverse:hover{background:hsl(var(--xft-c-on-scrim)/.24);color:hsl(var(--xft-c-on-scrim));box-shadow:none}
.xft-btn.xft-v-tab,.xft-btn.xft-v-subtab{background:transparent;border-color:transparent;box-shadow:none}
.xft-btn.xft-v-host{background:transparent;border-color:transparent;box-shadow:none}
.xft-btn[data-xft-float]{position:absolute;z-index:var(--xft-z-float)}
.xft-btn[data-xft-float=bottom-end]{right:14px;bottom:calc(14px + var(--xft-float-off,0px))}
.xft-btn[data-xft-float=bottom-start]{left:14px;bottom:calc(14px + var(--xft-float-off,0px))}
.xft-btn[data-xft-float=top-end]{right:14px;top:calc(14px + var(--xft-float-off,0px))}
.xft-btn[data-xft-float=top-start]{left:14px;top:calc(14px + var(--xft-float-off,0px))}
.xft-btn.xft-jumpbtn{width:var(--xft-size-float);height:var(--xft-size-float);padding:0;font-size:15px;line-height:1;border-radius:var(--xft-r-md);background:hsl(var(--xft-c-surface-1));border-color:hsl(var(--xft-c-line));color:hsl(var(--xft-c-text-2));box-shadow:var(--xft-elev-3);transition:transform var(--xft-dur-fast) var(--xft-ease-out),box-shadow var(--xft-dur-base) var(--xft-ease-out),background-color var(--xft-dur-fast) var(--xft-ease-out)}
.xft-jumpbtn:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));box-shadow:var(--xft-elev-4)}
.xft-jumpbtn:active{transform:translateY(1px) scale(.98)}

/* ---- 5. Tabs, segmented sub-tabs, count --------------------------------- */
.xft-tabs{display:flex;align-items:center;gap:var(--xft-sp-1);padding:0 var(--xft-sp-5);min-height:40px;border-bottom:1px solid hsl(var(--xft-c-line));background:hsl(var(--xft-c-surface-1));flex:none;position:relative}
.xft-tabs .xft-tab{position:relative;height:40px;padding:0 var(--xft-sp-5);border:0;border-radius:0;background:transparent;box-shadow:none;color:hsl(var(--xft-c-text-3));font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-medium);gap:var(--xft-sp-3);transform:none}
.xft-tabs .xft-tab:hover{background:transparent;color:hsl(var(--xft-c-text));box-shadow:none}
.xft-tabs .xft-tab.xft-tab-active,.xft-tabs .xft-tab.xft-tab-active:hover{color:hsl(var(--xft-c-text));font-weight:var(--xft-fw-semibold);background:transparent;box-shadow:none}
.xft-tabs .xft-tab.xft-tab-active::after{content:"";position:absolute;left:var(--xft-sp-5);right:var(--xft-sp-5);bottom:0;height:2px;border-radius:2px;background:hsl(var(--xft-c-accent));animation:xft-fade var(--xft-dur-base) var(--xft-ease-out)}
.xft-tabs .xft-count{margin-left:auto;color:hsl(var(--xft-c-text-3));font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-variant-numeric:tabular-nums;white-space:nowrap}
.xft-tabs>.xft-menu{margin-left:var(--xft-sp-3)}
.xft-subtabs{display:flex;align-items:center;gap:var(--xft-sp-3);padding:var(--xft-sp-4) var(--xft-sp-5);border-bottom:1px solid hsl(var(--xft-c-line));background:hsl(var(--xft-c-surface-1));flex:none;min-width:0}
.xft-subtabs .xft-subtab{height:var(--xft-size-sm);padding:0 var(--xft-sp-5);border:1px solid transparent;border-radius:var(--xft-r-sm);background:transparent;box-shadow:none;color:hsl(var(--xft-c-text-3));font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-medium);transform:none}
.xft-subtabs .xft-subtab:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));box-shadow:none}
.xft-subtabs .xft-subtab.xft-tab-active,.xft-subtabs .xft-subtab.xft-tab-active:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));font-weight:var(--xft-fw-semibold);box-shadow:var(--xft-elev-1)}
.xft-subr{margin-left:auto;display:flex;align-items:center;gap:var(--xft-sp-3);min-width:0}
.xft-subr[hidden]{display:none}
.xft-dlbtn{height:var(--xft-size-md);min-width:74px;padding:0 var(--xft-sp-5);border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-accent));color:hsl(var(--xft-c-on-accent));border-color:transparent;box-shadow:var(--xft-elev-accent);font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);text-align:center}
.xft-dlbtn:hover{background:hsl(var(--xft-c-accent-hover));color:hsl(var(--xft-c-on-accent));box-shadow:var(--xft-elev-accent)}
.xft-dlbtn.xft-tab-active,.xft-dlbtn.xft-dl-run{background:hsl(var(--xft-c-accent-soft));color:hsl(var(--xft-c-accent));border-color:hsl(var(--xft-c-accent-line));box-shadow:none}

/* ---- 6. Dropdown menus / popover -------------------------------------- */
.xft-menu{position:relative;display:inline-grid;grid-template-columns:1fr;flex:none}
.xft-menu.xft-grow{flex:1 1 auto;min-width:0}
.xft-menu-alt{grid-area:1/1;visibility:hidden;height:0;overflow:hidden;white-space:nowrap;padding:0 28px 0 0;pointer-events:none;font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-medium)}
.xft-menu-btn{grid-area:1/1;height:var(--xft-size-sm);padding:0 var(--xft-sp-4);gap:var(--xft-sp-3);border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));border:1px solid hsl(var(--xft-c-line));box-shadow:var(--xft-elev-1);cursor:pointer;outline:none;flex:none;font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-medium);justify-content:center}
.xft-menu-btn:hover{background:hsl(var(--xft-c-surface-2));box-shadow:var(--xft-elev-2)}
.xft-menu-btn .xft-i{width:var(--xft-icon-xs);height:var(--xft-icon-xs);color:hsl(var(--xft-c-text-3));flex:none}
.xft-menu-btn.xft-tab-active{background:hsl(var(--xft-c-accent-soft));color:hsl(var(--xft-c-accent));border-color:hsl(var(--xft-c-accent-line));box-shadow:none}
.xft-fpop{position:absolute;top:calc(100% + 6px);right:0;min-width:200px;max-width:280px;max-height:280px;overflow:auto;scrollbar-width:thin;background:hsl(var(--xft-c-overlay));border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-lg);box-shadow:var(--xft-elev-3);padding:var(--xft-sp-3);z-index:var(--xft-z-popover);animation:xft-pop var(--xft-dur-base) var(--xft-ease-out)}
.xft-fpop-head{display:flex;gap:var(--xft-sp-3);padding:var(--xft-sp-1) var(--xft-sp-1) var(--xft-sp-3);border-bottom:1px solid hsl(var(--xft-c-line));margin-bottom:var(--xft-sp-2)}
.xft-fpop-head .xft-btn{height:var(--xft-size-sm);padding:0 var(--xft-sp-4);font-size:var(--xft-fs-2xs);background:transparent;border-color:transparent;color:hsl(var(--xft-c-text-2));box-shadow:none;justify-content:flex-start}
.xft-fpop-head .xft-btn:hover{background:hsl(var(--xft-c-surface-3));color:hsl(var(--xft-c-text))}
.xft-menu-item{display:flex;width:100%;height:var(--xft-size-md);padding:0 var(--xft-sp-4);justify-content:flex-start;gap:var(--xft-sp-4);font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-medium);background:transparent;border-color:transparent;box-shadow:none;color:hsl(var(--xft-c-text))}
.xft-menu-item:hover{background:hsl(var(--xft-c-surface-3));box-shadow:none}
.xft-menu-item .xft-i{width:var(--xft-icon-sm);height:var(--xft-icon-sm);color:hsl(var(--xft-c-accent))}
.xft-fpop label{display:flex;align-items:center;gap:var(--xft-sp-4);padding:var(--xft-sp-3) var(--xft-sp-4);border-radius:var(--xft-r-sm);font-size:var(--xft-fs-xs);color:hsl(var(--xft-c-text));cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.xft-fpop label:hover{background:hsl(var(--xft-c-surface-3))}
.xft-fpop label span{overflow:hidden;text-overflow:ellipsis}

/* ---- 7. Inputs, text, checkboxes/switches ------------------------------ */
.xft-input{height:var(--xft-size-md);min-width:0;padding:0 var(--xft-sp-4);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));box-shadow:var(--xft-elev-1);font:inherit;font-size:var(--xft-fs-xs);line-height:normal;outline:none;transition:border-color var(--xft-dur-fast) var(--xft-ease-out),box-shadow var(--xft-dur-fast) var(--xft-ease-out),background-color var(--xft-dur-fast) var(--xft-ease-out)}
.xft-input::placeholder{color:hsl(var(--xft-c-text-3))}
.xft-input:hover{border-color:hsl(var(--xft-c-line-strong))}
.xft-input:focus,.xft-input:focus-visible{border-color:hsl(var(--xft-c-accent));box-shadow:var(--xft-focus-soft);outline:none}
.xft-input:disabled{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text-3));cursor:not-allowed;box-shadow:none}
.xft-input.xft-size-sm{height:var(--xft-size-sm);font-size:var(--xft-fs-2xs)}
.xft-input.xft-grow{flex:1 1 auto}
.xft-linksbar .xft-input[type=search]{flex:1 1 auto;min-width:0}
.xft-textarea{min-width:0;padding:var(--xft-sp-4) var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));font:inherit;font-size:var(--xft-fs-xs);line-height:var(--xft-lh-body);resize:vertical;outline:none;box-shadow:var(--xft-elev-1)}
.xft-textarea:focus{border-color:hsl(var(--xft-c-accent));box-shadow:var(--xft-focus-soft)}
.xft-check,.xft-selbox{appearance:none;-webkit-appearance:none;display:inline-grid;place-items:center;width:16px;height:16px;margin:0;padding:0;border:1.5px solid hsl(var(--xft-c-line-strong));border-radius:var(--xft-r-xs);background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-on-accent));cursor:pointer;transition:background-color var(--xft-dur-fast) var(--xft-ease-out),border-color var(--xft-dur-fast) var(--xft-ease-out),transform var(--xft-dur-fast) var(--xft-ease-out)}
.xft-check:hover,.xft-selbox:hover{border-color:hsl(var(--xft-c-accent))}
.xft-check:checked,.xft-selbox:checked{background:hsl(var(--xft-c-accent));border-color:hsl(var(--xft-c-accent))}
.xft-check:checked::after,.xft-selbox:checked::after{content:"";width:9px;height:5px;border-left:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(-45deg) translate(0,-1px)}
.xft-check:focus-visible,.xft-selbox:focus-visible{outline:none;box-shadow:var(--xft-focus-soft)}
.xft-album-count>span,.xft-album-count{font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);color:hsl(var(--xft-c-text-2));background:hsl(var(--xft-c-surface-2));border-radius:var(--xft-r-pill);padding:2px 8px}

/* Switch: settings flag checkboxes (xft-set-check) render as toggles */
input.xft-set-check{appearance:none;-webkit-appearance:none;position:relative;justify-self:start;width:34px;height:20px;margin:0;padding:0;border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-surface-3));cursor:pointer;flex:none;transition:background-color var(--xft-dur-base) var(--xft-ease-out),border-color var(--xft-dur-base) var(--xft-ease-out)}
input.xft-set-check::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:hsl(var(--xft-c-surface-1));box-shadow:0 1px 2px hsl(var(--xft-shadow-ink)/.25);transition:transform var(--xft-dur-base) var(--xft-ease-spring)}
input.xft-set-check:checked{background:hsl(var(--xft-c-accent));border-color:hsl(var(--xft-c-accent))}
input.xft-set-check:checked::after{transform:translateX(14px)}
input.xft-set-check:focus-visible{outline:none;box-shadow:var(--xft-focus-soft)}

.xft-text{display:inline;min-width:0;color:inherit}
.xft-text.xft-tone-muted{color:hsl(var(--xft-c-text-2))}
.xft-text.xft-tone-accent{color:hsl(var(--xft-c-accent))}
.xft-text.xft-tone-primary{color:hsl(var(--xft-c-accent))}
.xft-text.xft-tone-destructive{color:hsl(var(--xft-c-destructive))}
.xft-text.xft-tone-inverse{color:hsl(var(--xft-c-on-scrim))}
.xft-text.xft-size-xs{font-size:var(--xft-fs-2xs)}
.xft-text.xft-size-sm{font-size:var(--xft-fs-xs)}
.xft-text.xft-size-md{font-size:var(--xft-fs-sm)}
.xft-text.xft-size-lg{font-size:var(--xft-fs-md)}
.xft-text.xft-size-xl{font-size:var(--xft-fs-lg)}
.xft-text.xft-w-normal{font-weight:var(--xft-fw-regular)}
.xft-text.xft-w-medium{font-weight:var(--xft-fw-medium)}
.xft-text.xft-w-semibold{font-weight:var(--xft-fw-semibold)}
.xft-text.xft-w-bold{font-weight:var(--xft-fw-bold)}
.xft-text.xft-num{font-variant-numeric:tabular-nums;font-family:var(--xft-font-mono)}
.xft-text.xft-truncate{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.xft-text.xft-align-left{text-align:left}
.xft-text.xft-align-center{text-align:center}
.xft-text.xft-align-right{text-align:right}
.xft-text.xft-grow{display:block;flex:1 1 auto}
.xft-text>.xft-i{margin-right:var(--xft-sp-2);width:var(--xft-icon-sm);height:var(--xft-icon-sm)}

/* ---- 8. Badge / layout / progress -------------------------------------- */
.xft-badge{display:inline-flex;align-items:center;justify-content:center;gap:var(--xft-sp-3);height:18px;min-width:18px;padding:0 var(--xft-sp-4);border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-surface-3));color:hsl(var(--xft-c-text-2));font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums}
.xft-badge svg.xft-i{width:var(--xft-icon-xs);height:var(--xft-icon-xs)}
.xft-badge.xft-tone-primary{background:hsl(var(--xft-c-accent));color:hsl(var(--xft-c-on-accent))}
.xft-badge.xft-tone-destructive{background:hsl(var(--xft-c-destructive));color:hsl(var(--xft-c-on-destructive))}
.xft-badge.xft-tone-inverse{background:hsl(var(--xft-c-text));color:hsl(var(--xft-c-ground))}
.xft-badge.xft-tone-muted{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text-2))}
.xft-badge.xft-size-xs{height:14px;padding:0 5px;font-size:10px}
.xft-badge.xft-size-sm{height:16px}
.xft-badge.xft-size-lg{height:22px;padding:0 var(--xft-sp-4);font-size:var(--xft-fs-xs)}
.xft-badge.xft-size-xl{height:26px;padding:0 var(--xft-sp-5);font-size:var(--xft-fs-xs)}
.xft-badge.xft-corner-center{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%)}
.xft-badge.xft-corner-start{position:absolute;top:var(--xft-sp-2);left:var(--xft-sp-2)}
.xft-badge.xft-corner-end{position:absolute;top:var(--xft-sp-2);right:var(--xft-sp-2)}
.xft-layout{display:flex;flex-direction:row;min-width:0}
.xft-layout.xft-col{flex-direction:column}
.xft-layout.xft-align-start{align-items:flex-start}
.xft-layout.xft-align-center{align-items:center}
.xft-layout.xft-align-end{align-items:flex-end}
.xft-layout.xft-align-stretch{align-items:stretch}
.xft-layout.xft-align-baseline{align-items:baseline}
.xft-layout.xft-grow{flex:1 1 auto}
.xft-layout.xft-scroll{overflow:auto}
.xft-progress-fill{display:block;height:100%;width:0;background:hsl(var(--xft-c-accent));border-radius:inherit;transition:width var(--xft-dur-base) var(--xft-ease-out)}

/* ---- 9. Download dashboard + job rows ---------------------------------- */
.xft-dlbar{margin:var(--xft-sp-4) var(--xft-sp-5) var(--xft-sp-2);padding:var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-lg);background:hsl(var(--xft-c-surface-1));box-shadow:var(--xft-elev-2);display:flex;flex-direction:column;gap:var(--xft-sp-4);flex:none;min-width:0}
.xft-dlbar[hidden]{display:none}
.xft-dlbar.xft-dl-run,.xft-dlbar.xft-dlzip{border-color:hsl(var(--xft-c-accent-line))}
.xft-dltop{display:flex;align-items:center;gap:var(--xft-sp-4);min-width:0}
.xft-dlname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--xft-font-mono);font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-medium);color:hsl(var(--xft-c-text))}
.xft-dlspd{color:hsl(var(--xft-c-text-2));font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-variant-numeric:tabular-nums;white-space:nowrap}
.xft-dlstop,.xft-dlclose{height:var(--xft-size-sm);padding:0 var(--xft-sp-4);font-size:var(--xft-fs-2xs);border-radius:var(--xft-r-sm);box-shadow:none;background:transparent;border-color:hsl(var(--xft-c-line));color:hsl(var(--xft-c-text-2));gap:var(--xft-sp-3);transform:none}
.xft-dlstop:hover,.xft-dlclose:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));border-color:hsl(var(--xft-c-line-strong));box-shadow:none}
.xft-dlclose{width:var(--xft-size-sm);padding:0}
.xft-dlprogrow{display:flex;align-items:center;gap:var(--xft-sp-4);min-width:0}
.xft-progress.xft-dlprog{flex:1 1 auto;height:8px;border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-surface-3));box-shadow:var(--xft-elev-inset);overflow:hidden;position:relative;margin:0}
.xft-dlzip .xft-dlprog .xft-progress-fill{width:100%!important;background:linear-gradient(90deg,transparent,hsl(var(--xft-c-accent)),transparent);background-size:200% 100%;animation:xft-dlslide var(--xft-dur-sheen) linear var(--xft-anim-iter)}
.xft-dlpct{min-width:4ch;text-align:right;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-variant-numeric:tabular-nums;color:hsl(var(--xft-c-text-2));flex:none}
.xft-dlstats{display:flex;align-items:center;gap:var(--xft-sp-5);color:hsl(var(--xft-c-text-3));font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;min-width:0}
.xft-dlstats .xft-text{display:inline-flex;align-items:center;gap:var(--xft-sp-2);min-width:0;overflow:hidden;text-overflow:ellipsis}
.xft-dlstats .xft-text:first-child{flex:1 1 auto}
.xft-dlstats .xft-i{width:var(--xft-icon-xs);height:var(--xft-icon-xs)}
.xft-dl-ok{color:hsl(var(--xft-c-success))}
.xft-dl-bad{color:hsl(var(--xft-c-destructive))}
.xft-dlrows{display:grid;grid-auto-rows:max-content;align-content:start;gap:var(--xft-sp-2);height:var(--xft-size-dl-area);overflow-y:auto;scrollbar-width:thin;padding:var(--xft-sp-1) 0}
.xft-dlrows[hidden]{display:none}
.xft-dlrow{display:grid;grid-template-columns:minmax(0,1fr) 56px auto minmax(0,max-content);grid-template-areas:"name bar pct meta";align-items:center;column-gap:var(--xft-sp-4);min-height:var(--xft-size-md);padding:var(--xft-sp-2) var(--xft-sp-4);border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-surface-2));box-shadow:var(--xft-elev-1);font-size:var(--xft-fs-2xs);min-width:0}
.xft-dlrowname{grid-area:name;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);line-height:1.2;color:hsl(var(--xft-c-text))}
.xft-progress.xft-dlrowbar{grid-area:bar;width:56px;height:6px;margin:0;align-self:center;border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-surface-3));box-shadow:var(--xft-elev-inset);overflow:hidden}
.xft-dlrowpct{grid-area:pct;min-width:4ch;text-align:right;white-space:nowrap;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);line-height:1.2;font-variant-numeric:tabular-nums;color:hsl(var(--xft-c-text-2))}
.xft-dlrowmeta{grid-area:meta;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);line-height:1.2;font-variant-numeric:tabular-nums;color:hsl(var(--xft-c-text-3))}
.xft-dlrow-bad{background:hsl(var(--xft-c-destructive-soft))}
.xft-dlrow-bad .xft-dlrowname,.xft-dlrow-bad .xft-dlrowpct,.xft-dlrow-bad .xft-dlrowmeta{color:hsl(var(--xft-c-destructive))}
.xft-dlrow-bad .xft-progress.xft-dlrowbar{background:hsl(var(--xft-c-destructive)/.25)}
.xft-progress.xft-tone-destructive .xft-progress-fill,.xft-dlrow-bad .xft-progress-fill{background:hsl(var(--xft-c-destructive))}

/* ---- 10. Scrollable body, links toolbar, links rows -------------------- */
.xft-body{overflow-y:auto;flex:1 1 auto;min-height:0;padding:var(--xft-sp-4) var(--xft-sp-5) var(--xft-sp-6);scrollbar-width:thin;scrollbar-color:hsl(var(--xft-c-line-strong)) transparent;overscroll-behavior:contain;background:hsl(var(--xft-c-surface-1))}
.xft-body::-webkit-scrollbar{width:8px}
.xft-body::-webkit-scrollbar-thumb{background:hsl(var(--xft-c-line-strong));border-radius:var(--xft-r-pill)}
.xft-body::-webkit-scrollbar-track{background:transparent}
.xft-linksbar{display:flex;align-items:center;gap:var(--xft-sp-4);padding:var(--xft-sp-4) var(--xft-sp-5);border-bottom:1px solid hsl(var(--xft-c-line));background:hsl(var(--xft-c-surface-1));flex:none}
.xft-linksbar[hidden]{display:none}
.xft-linksbar>.xft-btn{flex:none}
.xft-filter{position:relative}
.xft-lrow{display:grid;grid-template-columns:150px minmax(0,1fr);gap:var(--xft-sp-4);align-items:center;padding:var(--xft-sp-3) var(--xft-sp-1);border-bottom:1px solid hsl(var(--xft-c-line)/.7);min-height:34px}
.xft-lrow-first{padding-top:var(--xft-sp-4)}
.xft-lcell-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;color:hsl(var(--xft-c-text-2));font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-medium);background:none}
.xft-lcell-label:hover{text-decoration:underline;text-underline-offset:2px;color:hsl(var(--xft-c-accent))}
.xft-lcell-link{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:flex;align-items:center;gap:var(--xft-sp-4)}
.xft-lcell-link a{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--xft-font-mono);font-size:var(--xft-fs-xs);color:hsl(var(--xft-c-accent));text-decoration:none}
.xft-lcell-link a:hover{text-decoration:underline;text-underline-offset:2px}
.xft-lico{flex:none;width:14px;height:14px;object-fit:contain;border-radius:var(--xft-r-xs)}
.xft-lcopy{flex:none;height:var(--xft-size-xs);padding:0 var(--xft-sp-4);font-size:var(--xft-fs-2xs);line-height:1;border:1px solid transparent;border-radius:var(--xft-r-xs);background:transparent;color:hsl(var(--xft-c-text-3));box-shadow:none;gap:var(--xft-sp-2)}
.xft-lcopy:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));box-shadow:none}
.xft-empty{display:grid;place-items:center;gap:var(--xft-sp-2);padding:var(--xft-sp-8) var(--xft-sp-6);text-align:center;color:hsl(var(--xft-c-text-3));font-size:var(--xft-fs-xs)}

/* ---- 11. Settings drawer (inline card) --------------------------------- */
.xft-settings{flex:none;margin:var(--xft-sp-4) var(--xft-sp-5);padding:var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-lg);background:hsl(var(--xft-c-overlay));box-shadow:var(--xft-elev-3);display:flex;flex-direction:column;gap:var(--xft-sp-4);max-height:min(60vh,480px);overflow-y:auto;scrollbar-width:thin}
.xft-settings[hidden]{display:none}
.xft-settings.xft-vwin{animation:xft-drop var(--xft-dur-base) var(--xft-ease-out)}
.xft-settings.xft-vclose{animation:xft-out var(--xft-dur-fast) var(--xft-ease-in) both}
.xft-set-group{display:grid;gap:0}
.xft-set-row{display:flex;align-items:center;gap:var(--xft-sp-4);margin:0;padding:var(--xft-sp-4) var(--xft-sp-1);border-bottom:1px solid hsl(var(--xft-c-line)/.65);font-size:var(--xft-fs-xs);color:hsl(var(--xft-c-text));min-width:0}
.xft-set-row:last-child{border-bottom:0}
.xft-set-row>.xft-text:first-child{flex:0 0 42%;min-width:0;color:hsl(var(--xft-c-text-2));font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-medium);overflow-wrap:anywhere}
.xft-set-row>.xft-input{flex:1 1 auto;min-width:0;width:auto}
.xft-set-row>.xft-menu{flex:1 1 auto;min-width:0}
.xft-set-row>.xft-btn{flex:none}
.xft-set-row>.xft-set-cache{flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere}
.xft-set-row input[type=checkbox].xft-set-check{margin-left:auto}
.xft-set-adv{margin-top:var(--xft-sp-2)}
.xft-set-adv>summary{cursor:pointer;font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-semibold);color:hsl(var(--xft-c-text-2));padding:var(--xft-sp-3) var(--xft-sp-1);user-select:none;list-style:none;display:flex;align-items:center;justify-content:space-between}
.xft-set-adv>summary::-webkit-details-marker{display:none}
.xft-set-adv>summary::after{content:"";width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);transition:transform var(--xft-dur-base) var(--xft-ease-spring)}
.xft-set-adv[open]>summary::after{transform:rotate(-135deg)}
.xft-set-foot{display:flex;gap:var(--xft-sp-4);padding-top:var(--xft-sp-2)}
.xft-set-foot>.xft-btn{flex:1}
.xft-set-foot>.xft-btn:first-child{background:hsl(var(--xft-c-accent));color:hsl(var(--xft-c-on-accent));border-color:transparent;box-shadow:var(--xft-elev-accent)}
.xft-set-foot>.xft-btn:first-child:hover{background:hsl(var(--xft-c-accent-hover));box-shadow:var(--xft-elev-accent)}

/* ---- 12. AI tab: config card, chat bubbles, markdown, composer --------- */
.xft-ai{display:flex;flex-direction:column;gap:var(--xft-sp-4);height:100%;min-height:0}
.xft-ai-cfg{display:flex;flex-direction:column;gap:0;padding:var(--xft-sp-4) var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-lg);background:hsl(var(--xft-c-surface-1));box-shadow:var(--xft-elev-1)}
.xft-ai-cfg[hidden]{display:none}
.xft-ai-cfg .xft-set-row{padding:var(--xft-sp-3) 0}
.xft-ai-cfg .xft-set-row>.xft-text:first-child{flex:0 0 32%}
.xft-ai-hint{font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-3));line-height:var(--xft-lh-snug);margin:var(--xft-sp-3) 0 0;padding-top:var(--xft-sp-3);border-top:1px solid hsl(var(--xft-c-line))}
.xft-ai-testmsg{display:flex;align-items:center;gap:var(--xft-sp-3);font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-2));padding:var(--xft-sp-2) 0}
.xft-ai-testbad{color:hsl(var(--xft-c-destructive))}
.xft-ai-ctxrow{display:flex;align-items:center;gap:var(--xft-sp-3);font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-3));min-width:0}
.xft-ai-ctx{flex:1 1 auto;min-width:0;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-3));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.xft-ai-ctxrow .xft-btn{flex:none;height:26px;padding:0 var(--xft-sp-4);font-size:var(--xft-fs-2xs);border-radius:var(--xft-r-sm);box-shadow:none;background:transparent;border-color:hsl(var(--xft-c-line));color:hsl(var(--xft-c-text-2));gap:var(--xft-sp-3)}
.xft-ai-ctxrow .xft-btn:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text))}
.xft-ai-ctxrow .xft-ai-ctxtoggle{width:26px;padding:0}
.xft-progress.xft-ai-meter{flex:0 0 52px;width:52px;height:5px;margin:0;border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-surface-3));box-shadow:var(--xft-elev-inset);overflow:hidden}
.xft-ai-ctxinfo{display:flex;flex-direction:column;gap:var(--xft-sp-2);padding:var(--xft-sp-4) var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-lg);background:hsl(var(--xft-c-surface-1));box-shadow:var(--xft-elev-1)}
.xft-ai-ctxline{font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-2));line-height:var(--xft-lh-snug);font-family:var(--xft-font-mono);white-space:normal}
.xft-ai-ctxhint{font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-3));line-height:var(--xft-lh-snug)}
.xft-ai-clear{white-space:nowrap}
.xft-ai-log{display:flex;flex-direction:column;gap:var(--xft-sp-4);overflow-y:auto;flex:1 1 auto;min-height:120px;padding:var(--xft-sp-5);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-lg);background:hsl(var(--xft-c-ground));box-shadow:var(--xft-elev-inset);scrollbar-width:thin}
.xft-ai-log::-webkit-scrollbar{width:8px}
.xft-ai-log::-webkit-scrollbar-thumb{background:hsl(var(--xft-c-line-strong));border-radius:var(--xft-r-pill)}
.xft-ai-m{max-width:88%;padding:var(--xft-sp-4) var(--xft-sp-5);border-radius:var(--xft-r-lg);font-size:var(--xft-fs-xs);line-height:var(--xft-lh-body);white-space:pre-wrap;overflow-wrap:anywhere;box-shadow:var(--xft-elev-1);animation:xft-reveal var(--xft-dur-base) var(--xft-ease-out)}
.xft-ai-user{align-self:flex-end;background:hsl(var(--xft-c-accent-soft));color:hsl(var(--xft-c-text));border-bottom-right-radius:var(--xft-r-xs);box-shadow:none}
.xft-ai-asst{align-self:flex-start;background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));border:1px solid hsl(var(--xft-c-line));border-bottom-left-radius:var(--xft-r-xs);white-space:normal}
.xft-ai-err{align-self:flex-start;background:hsl(var(--xft-c-destructive-soft));border:1px solid hsl(var(--xft-c-destructive)/.25);color:hsl(var(--xft-c-destructive));box-shadow:none}
.xft-ai-note{align-self:center;max-width:100%;background:none;border:none;box-shadow:none;color:hsl(var(--xft-c-text-3));font-size:var(--xft-fs-2xs);font-style:italic;padding:2px 6px;animation:none}
.xft-ai-pend{background:hsl(var(--xft-c-surface-1));color:hsl(var(--xft-c-text));border:1px solid hsl(var(--xft-c-line));border-bottom-left-radius:var(--xft-r-xs);white-space:pre-wrap;align-self:flex-start}
.xft-ai-caret{display:inline-block;width:2px;height:1em;margin-left:3px;vertical-align:-.125em;background:hsl(var(--xft-c-accent));border-radius:1px;animation:xft-caret var(--xft-dur-caret) steps(1) var(--xft-anim-iter)}
.xft-ai-asst p,.xft-ai-pend p{margin:0 0 var(--xft-sp-3)}
.xft-ai-asst p:last-child,.xft-ai-pend p:last-child{margin-bottom:0}
.xft-ai-asst h2,.xft-ai-asst h3,.xft-ai-asst h4{margin:var(--xft-sp-4) 0 var(--xft-sp-2);font-size:var(--xft-fs-sm);line-height:var(--xft-lh-snug);font-weight:var(--xft-fw-bold)}
.xft-ai-asst h2{font-size:var(--xft-fs-md)}
.xft-ai-asst ul,.xft-ai-asst ol{margin:0 0 var(--xft-sp-3);padding-left:18px}
.xft-ai-asst li{margin:2px 0}
.xft-ai-asst blockquote{margin:0 0 var(--xft-sp-3);padding:var(--xft-sp-2) var(--xft-sp-5);border-left:3px solid hsl(var(--xft-c-line-strong));color:hsl(var(--xft-c-text-2))}
.xft-ai-asst hr{border:0;border-top:1px solid hsl(var(--xft-c-line));margin:var(--xft-sp-4) 0}
.xft-ai-asst a{color:hsl(var(--xft-c-accent));text-decoration:underline;word-break:break-all}
.xft-ai-icode{font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);background:hsl(var(--xft-c-surface-2));border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-xs);padding:1px 4px}
.xft-ai-code{margin:0 0 var(--xft-sp-3);padding:var(--xft-sp-4) var(--xft-sp-5);background:hsl(var(--xft-c-surface-2));border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-sm);overflow-x:auto;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);line-height:1.45;white-space:pre}
.xft-ai-asst .xft-ai-code:last-child{margin-bottom:0}
.xft-ai-quick{display:flex;gap:var(--xft-sp-3);flex-wrap:wrap}
.xft-ai-quick .xft-btn{height:var(--xft-size-sm);padding:0 var(--xft-sp-5);border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-surface-1));border:1px solid hsl(var(--xft-c-line));color:hsl(var(--xft-c-text-2));font-size:var(--xft-fs-2xs);box-shadow:var(--xft-elev-1);gap:var(--xft-sp-3)}
.xft-ai-quick .xft-btn:hover{border-color:hsl(var(--xft-c-line-strong));color:hsl(var(--xft-c-text));background:hsl(var(--xft-c-surface-1))}
.xft-ai-followups{display:flex;gap:var(--xft-sp-3);flex-wrap:wrap}
.xft-ai-followups:empty{display:none}
.xft-ai-followups .xft-btn{height:var(--xft-size-sm);padding:0 var(--xft-sp-5);border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-accent-soft));border:1px solid hsl(var(--xft-c-accent-line));color:hsl(var(--xft-c-text));font-size:var(--xft-fs-2xs);box-shadow:none;gap:var(--xft-sp-3)}
.xft-ai-followups .xft-btn:hover{border-color:hsl(var(--xft-c-accent));background:hsl(var(--xft-c-accent-soft))}
.xft-ai-bar{display:flex;gap:var(--xft-sp-4);align-items:flex-end;padding:var(--xft-sp-4);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-xl);background:hsl(var(--xft-c-surface-1));box-shadow:var(--xft-elev-1);transition:border-color var(--xft-dur-fast) var(--xft-ease-out),box-shadow var(--xft-dur-fast) var(--xft-ease-out)}
.xft-ai-bar:focus-within{border-color:hsl(var(--xft-c-accent-line));box-shadow:var(--xft-focus-soft)}
.xft-ai-input{flex:1 1 auto;min-width:0;resize:vertical;font:inherit;font-size:var(--xft-fs-xs);line-height:var(--xft-lh-body);padding:var(--xft-sp-3) var(--xft-sp-4);color:hsl(var(--xft-c-text));background:transparent;border:0;border-radius:var(--xft-r-sm);outline:none;box-shadow:none;min-height:40px}
.xft-ai-input::placeholder{color:hsl(var(--xft-c-text-3))}
.xft-ai-input:focus-visible{outline:none;box-shadow:none}
.xft-ai-input.xft-grow{flex:1 1 auto}
.xft-ai-send{flex:0 0 var(--xft-size-float);width:var(--xft-size-float);height:var(--xft-size-float);min-width:var(--xft-size-float);padding:0;border-radius:var(--xft-r-md);background:hsl(var(--xft-c-accent));color:hsl(var(--xft-c-on-accent));border-color:transparent;box-shadow:var(--xft-elev-accent);font-size:14px;line-height:1}
.xft-ai-send:hover{background:hsl(var(--xft-c-accent-hover));color:hsl(var(--xft-c-on-accent));box-shadow:var(--xft-elev-accent)}
.xft-ai-send svg.xft-i{width:var(--xft-icon-md);height:var(--xft-icon-md)}
.xft-ai-empty{color:hsl(var(--xft-c-text-3));font-size:var(--xft-fs-xs);padding:var(--xft-sp-7) var(--xft-sp-5)}

/* ---- 13. Virtualized media grid, cells, album tiles, group headers ----- */
.xft-vrows{position:relative}
.xft-vrows>*{position:absolute;left:0;right:0;top:0}
.xft-vrow{display:grid;grid-template-columns:repeat(var(--xft-grid-cols),minmax(0,1fr));gap:var(--xft-grid-gap)}
.xft-hq-top{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;transition:opacity var(--xft-dur-slow) var(--xft-ease-out);z-index:2;pointer-events:none}
.xft-cell .xft-hq-top{object-fit:cover}
.xft-hq-top.xft-hq-on{opacity:1}
.xft-cell{position:relative;aspect-ratio:1;overflow:hidden;border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-md);cursor:zoom-in;background:hsl(var(--xft-c-surface-2));padding:0;transition:box-shadow var(--xft-dur-base) var(--xft-ease-out),transform var(--xft-dur-base) var(--xft-ease-out)}
.xft-cell:hover{box-shadow:var(--xft-elev-tile-hover);transform:translateY(-2px);z-index:1}
.xft-cell img,.xft-cell video{width:100%;height:100%;object-fit:cover;display:block}
.xft-cell .xft-vtile{width:100%;height:100%;background:linear-gradient(135deg,hsl(var(--xft-c-ph-a)),hsl(var(--xft-c-ph-b)));display:flex;align-items:center;justify-content:center;position:relative}
.xft-vtile img{width:100%;height:100%;object-fit:cover;display:block}
.xft-cell-label{position:absolute;left:0;right:0;bottom:0;z-index:1;background:hsl(var(--xft-c-scrim)/.78);color:hsl(var(--xft-c-on-scrim));font-size:var(--xft-fs-2xs);line-height:1.25;padding:3px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
.xft-cell .xft-cell-badge{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:32px;height:32px;padding:0;line-height:normal;display:flex;align-items:center;justify-content:center;background:hsl(var(--xft-c-scrim)/.55);color:hsl(var(--xft-c-on-scrim));border-radius:50%;font-size:16px;pointer-events:none;z-index:1}
.xft-cell .xft-cell-badge svg.xft-i{width:16px;height:16px;margin-left:2px}
.xft-cell .xft-cell-badge.xft-badge-album{top:var(--xft-sp-3);left:var(--xft-sp-3);transform:none;width:auto;height:auto;min-width:0;display:inline-flex;padding:2px 6px;font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);line-height:1;background:hsl(var(--xft-c-scrim)/.7);color:hsl(var(--xft-c-on-scrim));border-radius:var(--xft-r-pill)}
.xft-selbox{position:absolute;top:var(--xft-sp-3);right:var(--xft-sp-3);z-index:2;width:18px;height:18px;border-radius:50%;border-color:hsl(var(--xft-c-on-scrim)/.85);background:hsl(var(--xft-c-scrim)/.45);opacity:0;transition:opacity var(--xft-dur-fast) var(--xft-ease-out),background-color var(--xft-dur-fast) var(--xft-ease-out)}
.xft-selbox:checked{background:hsl(var(--xft-c-accent));border-color:hsl(var(--xft-c-accent))}
.xft-cell:hover .xft-selbox,.xft-cell.xft-sel .xft-selbox{opacity:1}
.xft-cell.xft-sel{box-shadow:0 0 0 2px hsl(var(--xft-c-surface-1)),0 0 0 4px hsl(var(--xft-c-accent))}
.xft-cell.xft-sel::after{content:"";position:absolute;inset:0;background:hsl(var(--xft-c-accent)/.14);pointer-events:none;z-index:1}
.xft-cell.xft-stalled img,.xft-cell.xft-stalled video,.xft-cell.xft-stalled .xft-vtile{opacity:.45}
.xft-cell.xft-broken{background:hsl(var(--xft-c-destructive-soft));border-color:transparent}
.xft-cell .xft-frame-note,.xft-vslot .xft-frame-note,.xft-vthumb .xft-frame-note,.xft-embed-host .xft-frame-note{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);z-index:2;display:inline-flex;align-items:center;gap:var(--xft-sp-2);padding:3px 8px;border-radius:var(--xft-r-pill);background:hsl(var(--xft-c-scrim)/.72);color:hsl(var(--xft-c-on-scrim));font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);line-height:1.2;white-space:nowrap;pointer-events:none;max-width:calc(100% - 12px);overflow:hidden;text-overflow:ellipsis}
.xft-cell .xft-frame-note .xft-text,.xft-vslot .xft-frame-note .xft-text,.xft-vthumb .xft-frame-note .xft-text,.xft-embed-host .xft-frame-note .xft-text{color:inherit;font-size:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block}
.xft-cell.xft-broken .xft-frame-note,.xft-vslot.xft-broken .xft-frame-note,.xft-vthumb.xft-broken .xft-frame-note,.xft-embed-host.xft-broken .xft-frame-note{background:hsl(var(--xft-c-destructive));color:hsl(var(--xft-c-on-destructive))}
.xft-vthumb .xft-frame-note{padding:2px 5px;max-width:calc(100% - 6px)}
.xft-cell.xft-loading,.xft-vslot.xft-loading,.xft-embed-host.xft-loading{background:hsl(var(--xft-c-skel));animation:xft-skel-pulse var(--xft-dur-shimmer) ease-in-out var(--xft-anim-iter)}
.xft-cell.xft-loading::after,.xft-vslot.xft-loading::after,.xft-embed-host.xft-loading::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 20%,hsl(var(--xft-c-skel-hi)/.7) 50%,transparent 80%);animation:xft-shimmer var(--xft-dur-shimmer) linear var(--xft-anim-iter)}
.xft-cell.xft-out{animation:xft-out var(--xft-dur-base) var(--xft-ease-in) both;pointer-events:none}
.xft-vrow.xft-nopop img,.xft-vrow.xft-nopop video,.xft-vrow.xft-nopop .xft-vtile{animation:none}
.xft-cell video,.xft-cell .xft-vtile{animation:xft-pop var(--xft-dur-base) var(--xft-ease-out) both}
.xft-cell img,.xft-vthumb img,.xft-vslot img{opacity:0;filter:blur(6px);transition:opacity var(--xft-dur-slow) var(--xft-ease-out),filter var(--xft-dur-slow) var(--xft-ease-out)}
.xft-cell img.xft-ok,.xft-vthumb img.xft-ok,.xft-vslot img.xft-ok{opacity:1;filter:blur(0)}
.xft-vslot.xft-stalled img,.xft-vslot.xft-stalled video,.xft-vthumb.xft-stalled img,.xft-vthumb.xft-stalled video,.xft-embed-host.xft-stalled video,.xft-embed-host.xft-stalled iframe{opacity:.45}
.xft-vslot.xft-broken,.xft-vthumb.xft-broken,.xft-embed-host.xft-broken{background:hsl(var(--xft-c-destructive-soft));border-color:transparent}
.xft-album-tile{flex-direction:column;gap:var(--xft-sp-2)}
.xft-album-host{position:absolute;top:var(--xft-sp-3);left:var(--xft-sp-3);z-index:1;display:flex;align-items:center;gap:var(--xft-sp-2);max-width:calc(100% - 12px);padding:2px 7px;font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);line-height:var(--xft-lh-tight);color:hsl(var(--xft-c-text));background:hsl(var(--xft-c-surface-1)/.9);border:1px solid hsl(var(--xft-c-line));border-radius:var(--xft-r-pill);box-shadow:var(--xft-elev-1);white-space:nowrap;overflow:hidden;pointer-events:none}
.xft-album-host .xft-text{overflow:hidden;text-overflow:ellipsis;font-size:inherit;color:inherit}
.xft-album-host .xft-lico{flex:none;width:12px;height:12px;object-fit:contain}
.xft-album-fail{display:flex;flex-direction:column;align-items:center;gap:var(--xft-sp-2);font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);color:hsl(var(--xft-c-text-2))}
.xft-album-count{position:relative;z-index:1;display:inline-flex}

.xft-ghead{display:flex;align-items:center;gap:var(--xft-sp-4);height:var(--xft-size-ghead);user-select:none;min-width:0}
.xft-ghead.xft-gjump{cursor:pointer}
.xft-ghead.xft-gsub{height:var(--xft-size-subhead);padding-left:var(--xft-sp-6)}
.xft-glabel{font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-semibold);color:hsl(var(--xft-c-text));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:70%}
.xft-gsub .xft-glabel{font-weight:var(--xft-fw-medium);font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-text-2))}
.xft-gline{flex:1 1 auto;height:1px;min-width:var(--xft-sp-6);background:hsl(var(--xft-c-line));border:0}
.xft-galbum .xft-glabel{max-width:none;color:hsl(var(--xft-c-text));text-decoration:none}
.xft-galbum .xft-glabel:hover{text-decoration:underline}
.xft-gicon{flex:none;width:18px;height:18px;border-radius:var(--xft-r-xs);overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-bold);color:hsl(var(--xft-c-text-2));background:hsl(var(--xft-c-surface-3))}
.xft-gicon img{width:100%;height:100%;object-fit:contain;display:block}
.xft-gcount{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:18px;padding:1px 6px;border-radius:var(--xft-r-pill);font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-weight:var(--xft-fw-semibold);color:hsl(var(--xft-c-text-2));background:hsl(var(--xft-c-surface-2))}
.xft-ghead .xft-dlhead{flex:none;height:var(--xft-size-xs);padding:0 var(--xft-sp-4);margin-left:0;font-size:var(--xft-fs-2xs);line-height:1;border-radius:var(--xft-r-xs);background:transparent;border-color:transparent;color:hsl(var(--xft-c-text-3));box-shadow:none;gap:var(--xft-sp-2)}
.xft-ghead .xft-dlhead:hover{background:hsl(var(--xft-c-surface-2));color:hsl(var(--xft-c-text));box-shadow:none}

/* ---- 14. Viewer (always dark media surface) ---------------------------- */
#xft-viewer{position:fixed;inset:0 auto auto 0;width:100vw;min-height:100vh;background:hsl(var(--xft-c-scrim)/.94);color:hsl(var(--xft-c-on-scrim));font-family:var(--xft-font-ui);z-index:10000;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:var(--xft-sp-3);padding:var(--xft-sp-2) 0;box-sizing:border-box}
#xft-viewer.xft-vwin{animation:xft-pop var(--xft-dur-base) var(--xft-ease-out)}
#xft-viewer.xft-vclose{animation:xft-out var(--xft-dur-fast) var(--xft-ease-in) both}
.xft-viewer-bar{display:flex;gap:var(--xft-sp-4);align-items:center;color:hsl(var(--xft-c-on-scrim));font-size:var(--xft-fs-xs);height:var(--xft-size-xl);flex:none;white-space:nowrap;max-width:98vw;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;padding:0 var(--xft-sp-5);border:1px solid hsl(var(--xft-c-on-scrim)/.12);border-radius:var(--xft-r-lg);background:hsl(var(--xft-c-on-scrim)/.06);box-shadow:var(--xft-elev-2)}
.xft-viewer-bar>span:first-child{font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);color:hsl(var(--xft-c-on-scrim)/.7);font-variant-numeric:tabular-nums}
.xft-viewer-bar>span:first-child{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs)}
#xft-viewer .xft-btn{height:var(--xft-size-md);padding:0 var(--xft-sp-4);border-radius:var(--xft-r-sm);background:hsl(var(--xft-c-on-scrim)/.14);color:hsl(var(--xft-c-on-scrim));border:1px solid hsl(var(--xft-c-on-scrim)/.2);box-shadow:none;font-size:var(--xft-fs-2xs);gap:var(--xft-sp-3)}
#xft-viewer .xft-btn:hover{background:hsl(var(--xft-c-on-scrim)/.24);color:hsl(var(--xft-c-on-scrim))}
#xft-viewer .xft-btn:disabled{opacity:.4}
#xft-viewer .xft-btn:focus-visible{outline:none;box-shadow:0 0 0 2px hsl(var(--xft-c-on-scrim)/.2),0 0 0 4px hsl(var(--xft-c-accent))}
.xft-vstage{height:min(80vh,calc(100vh - 160px));width:min(92vw,1120px);display:flex;align-items:center;justify-content:center}
.xft-vslot{position:relative;height:min(80vh,calc(100vh - 160px));width:min(92vw,1120px);display:flex;align-items:center;justify-content:center;background:hsl(0 0% 0%/.55);border-radius:var(--xft-r-sm);overflow:hidden}
.xft-vslot.xft-vimg{width:min(45vh,420px)}
.xft-vslot img,.xft-vslot video{max-width:100%;max-height:100%;object-fit:contain}
.xft-vslot img.xft-ok{width:auto;height:auto}
.xft-vfit .xft-vslot img{max-width:none;max-height:none;width:auto;height:auto}
.xft-vfit .xft-vslot{overflow:auto}
#xft-viewer iframe{width:min(92vw,1120px);aspect-ratio:16/9;max-height:80vh;border:0;border-radius:var(--xft-r-sm);background:#000}
.xft-embed-host{position:relative;display:flex;align-items:center;justify-content:center;width:min(92vw,1120px);aspect-ratio:16/9;max-height:80vh;border-radius:var(--xft-r-sm);background:#000;overflow:hidden}
#xft-viewer .xft-embed-host video{width:100%;height:100%;object-fit:contain;display:block;background:#000}
#xft-viewer .xft-embed-host iframe{width:100%;height:100%;border:0;background:#000}
.xft-viewer-strip{display:flex;gap:var(--xft-sp-3);overflow-x:auto;max-width:94vw;padding:var(--xft-sp-3) var(--xft-sp-5);border-top:1px solid hsl(var(--xft-c-on-scrim)/.1);scrollbar-width:thin;flex:none;justify-content:flex-start;align-items:center}
.xft-vthumb{flex:0 0 var(--xft-size-thumb);width:var(--xft-size-thumb);height:var(--xft-size-thumb);padding:0;border:0;border-radius:var(--xft-r-sm);overflow:hidden;cursor:pointer;background:hsl(var(--xft-c-on-scrim)/.08);position:relative;opacity:.5;transition:opacity var(--xft-dur-fast) var(--xft-ease-out)}
.xft-vthumb:hover{opacity:.95}
.xft-vthumb img,.xft-vthumb video{width:100%;height:100%;object-fit:cover;display:block}
.xft-vthumb-active{opacity:1;box-shadow:none;border:0}
.xft-vthumb-active::after{content:"";position:absolute;inset:0;z-index:2;border:2px solid hsl(var(--xft-c-accent));border-radius:inherit;pointer-events:none}
.xft-vthumb-active img,.xft-vthumb-active video{opacity:1}
.xft-vthumb.xft-stalled,.xft-vthumb.xft-broken{opacity:1}

/* ---- 15. Page widgets (host surface — currentColor only) --------------- */
.xft-rbtn{display:flex;align-items:center;gap:var(--xft-sp-3);width:100%;margin:var(--xft-sp-4) 0 0;padding:var(--xft-sp-3) var(--xft-sp-5);cursor:pointer;font:inherit;font-size:var(--xft-fs-xs);font-weight:var(--xft-fw-medium);line-height:1.3;color:inherit;opacity:.8;background:transparent;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:var(--xft-r-md);box-shadow:none;transition:background-color var(--xft-dur-fast) var(--xft-ease-out),opacity var(--xft-dur-fast) var(--xft-ease-out),border-color var(--xft-dur-fast) var(--xft-ease-out)}
.xft-rbtn:hover,.xft-rbtn:focus-visible{opacity:1;background:color-mix(in srgb,currentColor 8%,transparent);border-color:color-mix(in srgb,currentColor 38%,transparent);outline:none;box-shadow:none}
.xft-rbtn:active{transform:translateY(1px)}
.xft-rbtn .xft-i{width:16px;height:16px;flex:none}
.xft-sukbtn{gap:var(--xft-sp-4)}
.xft-sukbtn span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.xft-rwrap{display:block;margin:var(--xft-sp-4) 0 2px;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:var(--xft-r-lg);overflow:hidden;font-size:var(--xft-fs-xs);color:inherit;background:color-mix(in srgb,currentColor 3%,transparent);box-shadow:0 1px 2px color-mix(in srgb,currentColor 8%,transparent)}
.xft-rwrap[hidden]{display:none!important}
.xft-rtable{display:flex;flex-direction:column;min-width:0;font-size:var(--xft-fs-xs);color:inherit;font-variant-numeric:tabular-nums}
.xft-rrow{display:grid;grid-template-columns:72px 132px minmax(0,1fr);gap:var(--xft-sp-4);padding:var(--xft-sp-3) var(--xft-sp-5);align-items:center;min-height:var(--xft-size-md)}
.xft-rrow+.xft-rrow{border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}
.xft-trow:hover{background:color-mix(in srgb,currentColor 6%,transparent)}
.xft-rhead{background:color-mix(in srgb,currentColor 8%,transparent);color:inherit;font-weight:var(--xft-fw-semibold);font-size:var(--xft-fs-2xs);letter-spacing:var(--xft-tr-caps);text-transform:uppercase}
.xft-rwrap a{text-decoration:underline;text-underline-offset:2px}
.xft-rnum{white-space:nowrap;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs)}
.xft-rdate{opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs)}
.xft-rsnip{min-width:0;word-break:break-word;color:inherit}
.xft-rload{display:block;padding:var(--xft-sp-4) var(--xft-sp-5);color:inherit;opacity:.7}
.xft-rmore{display:block;padding:var(--xft-sp-3) var(--xft-sp-5);font-size:var(--xft-fs-2xs);border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}
.xft-table-empty{display:block;padding:var(--xft-sp-4) var(--xft-sp-5);color:inherit;opacity:.7}
.xft-suk-h{display:flex;align-items:center;gap:var(--xft-sp-4);padding:var(--xft-sp-3) var(--xft-sp-5);font-weight:var(--xft-fw-semibold);min-height:32px}
.xft-suk-q{color:inherit;font-family:var(--xft-font-mono);font-size:var(--xft-fs-xs)}
.xft-suk-st{font-weight:var(--xft-fw-regular);opacity:.75;font-size:var(--xft-fs-2xs)}
.xft-suk-h .xft-spinner{width:14px;height:14px;margin:0}
.xft-suk-code+.xft-suk-code{border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}
.xft-suk .xft-rrow{grid-template-columns:28px minmax(0,1fr) 62px 84px 24px 24px 28px;gap:var(--xft-sp-4);align-items:center;height:28px;min-height:28px;box-sizing:border-box;padding:var(--xft-sp-2) var(--xft-sp-5)}
.xft-suk .xft-tcell{min-width:0}
.xft-suk .xft-tcell:nth-child(n+3){text-align:right;white-space:nowrap}
.xft-suk .xft-rtable{max-height:168px;overflow-y:auto}
.xft-suk .xft-rhead{position:sticky;top:0;z-index:var(--xft-z-sticky);height:28px;min-height:28px}
.xft-suk .xft-rrow:not(.xft-rhead) .xft-tcell:nth-child(n+3){opacity:.8}
.xft-suk-t{display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal;overflow-wrap:normal}
.xft-suk-mag{display:inline-flex}
.xft-suk-mag svg{width:14px;height:14px}
.xft-suk .xft-rrow .xft-tcell{font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs)}

/* ---- 16. Sorted clones + host helpers ---------------------------------- */
article.xf-fetched{border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:var(--xft-r-lg);margin:var(--xft-sp-4) 0;padding:var(--xft-sp-4) var(--xft-sp-5);background:transparent}
.xft-clone-head{font-size:var(--xft-fs-2xs);color:inherit;opacity:.7;margin-bottom:var(--xft-sp-3);font-family:var(--xft-font-mono)}
.xft-show-more{display:block;margin:var(--xft-sp-4) auto}
.xft-sort-marker{display:none}
.xft-pulse{outline:3px solid transparent;animation:xftpulse 1.6s ease-out 2}
#xft-sort-btn{margin-left:var(--xft-sp-2);cursor:pointer}

/* ---- 17. Panel note bar ------------------------------------------------ */
.xft-note{flex:none;margin:var(--xft-sp-3) var(--xft-sp-5) var(--xft-sp-5);padding:var(--xft-sp-4) var(--xft-sp-5);border-radius:var(--xft-r-md);background:hsl(var(--xft-c-accent-soft));color:hsl(var(--xft-c-text));font-size:var(--xft-fs-2xs);line-height:var(--xft-lh-snug);box-shadow:var(--xft-elev-1)}
.xft-note[hidden]{display:none}
.xft-note.xft-tone-info{background:hsl(var(--xft-c-accent-soft));color:hsl(var(--xft-c-accent))}
.xft-note.xft-tone-warning{background:hsl(var(--xft-c-warning-soft));color:hsl(var(--xft-c-warning))}
.xft-note.xft-tone-error{background:hsl(var(--xft-c-destructive-soft));color:hsl(var(--xft-c-destructive))}
.xft-note.xft-tone-success{background:hsl(var(--xft-c-success-soft));color:hsl(var(--xft-c-success))}

/* ---- 18. TikTok web surface (SPEC-T4) ---------------------------------- */
.xft-tk-grid{display:block;min-width:0;position:relative}
.xft-tk-entry{margin-bottom:var(--xft-grid-gap)}
.xft-tk-hdr{display:block;min-width:0}
.xft-tk-probe{visibility:hidden;pointer-events:none}
.xft-tk-sp{display:block;flex:none;min-height:0;pointer-events:none;visibility:hidden}
.xft-tk-ph{display:flex;align-items:center;justify-content:center;width:100%;height:100%;color:hsl(var(--xft-c-text-3));background:linear-gradient(135deg,hsl(var(--xft-c-ph-a)),hsl(var(--xft-c-ph-b)))}
.xft-tk-ph .xft-i{width:28px;height:28px}
.xft-tk-count{color:hsl(var(--xft-c-text-3));font-family:var(--xft-font-mono);font-size:var(--xft-fs-2xs);font-variant-numeric:tabular-nums;white-space:nowrap;flex:none}
.xft-tk-toolbar{gap:var(--xft-sp-4)}
.xft-tk-toolbar .xft-dlbtn{height:var(--xft-size-sm);padding:0 var(--xft-sp-5);font-size:var(--xft-fs-2xs)}
.xft-tk-dl{flex:none;min-width:0}
.xft-tk-dl:empty{display:none}

/* Login wall dismissal: only modal overlays carrying a login credential form
   (or the neutral fixture marker) are hidden, and never any #xft-* node. The
   root attribute also restores page scroll when the host locked body/html. */
html[data-xft-tk-nowall="1"] [data-xft-tk-login="1"]:not([id^="xft-"]),
html[data-xft-tk-nowall="1"] [data-xft-tk-hide="1"]:not([id^="xft-"]){display:none!important}
html[data-xft-tk-nowall="1"] [role="dialog"][aria-modal="true"]:has(form input[type="password"]):not([id^="xft-"]),
html[data-xft-tk-nowall="1"] [role="dialog"][aria-modal="true"]:has(form input[name="username"]):not([id^="xft-"]),
html[data-xft-tk-nowall="1"] [role="dialog"][aria-modal="true"]:has(form input[autocomplete="username"]):not([id^="xft-"]){display:none!important}
html[data-xft-tk-nowall="1"],html[data-xft-tk-nowall="1"] body{overflow:auto!important}
      `];
    }
