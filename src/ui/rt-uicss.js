// rt-uicss: The whole embedded stylesheet as uiCss() (one labelled block per component, tokens only, rule order preserved); injectStyles() in rt-boot.js concatenates tokens + font faces + uiCss().
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // Design system: shadcn/ui's token set (zinc palette, HSL custom
    // properties, --radius scale) ported to plain CSS. Everything is
    // scoped with the --xft-* prefix so the host page is untouched;
    // component rules consume tokens only — never raw colors. Rule order
    // is the cascade: append new blocks, never reorder old ones.
    function uiCss() {
      return [
      // ---- surfaces ----
      '#xft-panel{position:fixed;top:0;right:0;bottom:0;width:560px;max-width:100vw;display:flex;flex-direction:column;background:hsl(var(--xft-bg));color:hsl(var(--xft-fg));border-left:1px solid hsl(var(--xft-border));box-shadow:0 10px 40px hsl(240 10% 3.9%/.18);z-index:9999;font-size:12px;line-height:1.5;font-family:var(--xft-font);transform:translateX(100%);transition:transform .28s cubic-bezier(.16,1,.3,1)}',
      '#xft-panel.xft-open{transform:translateX(0)}',
      // form controls never inherit a font: a host `button,select,input{font-family}` rule
      // (stock XenForo has one) beats the panel stack unless each control is told otherwise
      // !important: some themes mark theirs !important too
      '#xft-panel button,#xft-panel input,#xft-panel select,#xft-panel textarea,#xft-viewer button,#xft-viewer select{font-family:inherit !important}',
      '#xft-edge-btn{position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:9998;border:1px solid hsl(var(--xft-border));border-right:none;border-radius:calc(var(--xft-radius) - 2px) 0 0 calc(var(--xft-radius) - 2px);background:hsl(var(--xft-bg));color:hsl(var(--xft-fg));padding:10px 8px;cursor:pointer;font-size:16px;line-height:1;font-family:var(--xft-font);box-shadow:0 4px 16px hsl(240 10% 3.9%/.15);transition:background .15s,opacity .2s}',
      '#xft-edge-btn:hover{background:hsl(var(--xft-accent))}',
      '#xft-edge-btn.xft-edge-hidden{opacity:0;pointer-events:none}',
      // ---- button (secondary / outline / ghost variants) ----
      '.xft-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;padding:0 10px;border:1px solid transparent;border-radius:calc(var(--xft-radius) - 4px);background:hsl(var(--xft-secondary));color:hsl(var(--xft-secondary-fg));font-size:12px;font-weight:500;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,color .15s;user-select:none}',
      '.xft-btn:hover{background:hsl(var(--xft-accent));color:hsl(var(--xft-accent-fg))}',
      '.xft-btn:focus-visible,#xft-edge-btn:focus-visible,.xft-cell:focus-visible,.xft-vthumb:focus-visible{outline:2px solid transparent;box-shadow:0 0 0 2px hsl(var(--xft-bg)),0 0 0 4px hsl(var(--xft-ring))}',
      '.xft-btn:disabled{opacity:.45;cursor:default;pointer-events:none}',
      // outline only, and immune to host `svg{fill|stroke}` rules
      'svg.xft-i,svg.xft-i *{fill:none!important;stroke:currentColor!important;stroke-width:2!important;stroke-linecap:round!important;stroke-linejoin:round!important;vector-effect:none!important}',
      'svg.xft-i{width:1em;height:1em;flex:none;display:inline-block!important;vertical-align:-.125em;overflow:visible}',
      // icon-only button: square box, the label is clipped screen-reader text
      '.xft-btn.xft-btn-icon{width:26px;padding:0}',
      '.xft-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
      '.xft-jumpbtn.xft-btn-icon{width:32px;font-size:16px}',
      '.xft-ai-send.xft-btn-icon{font-size:16px}',
      '.xft-ai-testmsg{display:flex;align-items:center;gap:4px}',
      '.xft-ai-caret{display:inline-block;width:2px;height:1em;margin-left:2px;vertical-align:-.125em;background:hsl(var(--xft-fg));animation:xft-caret 1s steps(1) infinite}',
      '@keyframes xft-caret{50%{opacity:0}}',
      // 0.29.3: our own display rules (inline-flex on buttons, flex/grid on
      // rows/bars) outrank the UA's [hidden]{display:none} — every element
      // we toggle via el.hidden stayed VISIBLE (download Stop button never
      // disappeared after a run). Scoped hard reset, !important against our
      // own non-important display rules; matches only our namespaced
      // elements so the host page is untouched.
      '#xft-panel [hidden],#xft-viewer [hidden],#xft-edge-btn[hidden],[class^="xft-"][hidden],[class*=" xft-"][hidden]{display:none!important}',
      // fetch spinner (page-loading indicator)
      '.xft-spinner{display:inline-block;vertical-align:-1px;width:11px;height:11px;margin-right:4px;border:2px solid hsl(var(--xft-border));border-top-color:hsl(var(--xft-primary));border-radius:50%;animation:xft-rot .7s linear infinite}',
      '@keyframes xft-rot{to{transform:rotate(360deg)}}',
      // removal fade-out + pop suppression on rebuild
      '.xft-cell.xft-out{animation:xft-out .22s ease-in both;pointer-events:none}',
      '.xft-vrow.xft-nopop img,.xft-vrow.xft-nopop video,.xft-vrow.xft-nopop .xft-vtile{animation:none}',
      // viewer + settings open/close
      '#xft-viewer.xft-vwin{animation:xft-pop .2s ease-out}',
      '#xft-viewer.xft-vclose{animation:xft-out .16s ease-in both}',
      '.xft-settings.xft-vwin{animation:xft-drop .18s ease-out}',
      '.xft-settings.xft-vclose{animation:xft-out .14s ease-in both}',
      '@keyframes xft-drop{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:translateY(0)}}',
      // ---- bars / rows ----
      '.xft-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid hsl(var(--xft-border));user-select:none}',
      '.xft-title{font-weight:600;letter-spacing:-.01em;margin-right:auto;white-space:nowrap}',
      '.xft-progress{font-variant-numeric:tabular-nums;color:hsl(var(--xft-muted-fg));margin-right:4px}',
      // shadcn TabsList: muted rounded track; active trigger = surface + shadow
      '.xft-tabs{display:flex;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid hsl(var(--xft-border));background:hsl(var(--xft-muted))}',
      '.xft-tabs .xft-tab{background:transparent;border-color:transparent;color:hsl(var(--xft-muted-fg))}',
      '.xft-tabs .xft-tab:hover{background:hsl(var(--xft-fg)/.08);color:hsl(var(--xft-fg))}',
      '.xft-tabs .xft-tab-active,.xft-tabs .xft-tab-active:hover{background:hsl(var(--xft-bg));color:hsl(var(--xft-fg));border-color:hsl(var(--xft-border));box-shadow:0 1px 2px hsl(240 10% 3.9%/.1)}',
      '.xft-count{margin-left:auto;color:hsl(var(--xft-muted-fg));font-variant-numeric:tabular-nums}',
      // ---- uiMenu (0.35.0): ONE dropdown control for every menu (order,
      // group, Select, User, Domain + the three AI menus). The button wears
      // the old native select's chrome (22px, 11px, radius 6) so all eight
      // read as one control family; the wrapper keeps the legacy class and
      // anchors the .xft-fpop popup
      '.xft-menu{position:relative;display:inline-grid;grid-template-columns:1fr;flex:none}',
      '.xft-menu.xft-grow{flex:1 1 auto}',
      // the sizer: the widest option label, hidden, sharing the button's cell
      '.xft-menu-alt{grid-area:1/1;visibility:hidden;height:0;overflow:hidden;white-space:nowrap;padding:0 23px 0 0;pointer-events:none}',
      '.xft-menu-btn{grid-area:1/1;height:22px;font-size:11px;font-weight:400;padding:0 4px;gap:6px;border-radius:6px;background:hsl(var(--xft-secondary));color:hsl(var(--xft-fg));border:1px solid hsl(var(--xft-border));box-shadow:none;cursor:pointer;outline:none;flex:none}',
      '.xft-menu-btn .xft-i{width:12px;height:12px;color:hsl(var(--xft-muted-fg))}',
      '.xft-menu-item{display:flex;width:100%;height:22px;padding:0 8px;font-size:11px;font-weight:400;background:transparent;color:hsl(var(--xft-fg));justify-content:flex-start;border-color:transparent}',
      '.xft-subtabs{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid hsl(var(--xft-border))}',
      '.xft-subtabs[hidden]{display:none}',
      '.xft-subtab{font-size:11px;height:22px;padding:0 8px;background:transparent;color:hsl(var(--xft-muted-fg))}',
      '.xft-subtab:hover{background:hsl(var(--xft-accent));color:hsl(var(--xft-accent-fg))}',
      // shadcn Toggle active: secondary chip, readable on the plain panel bg
      '.xft-subtab.xft-tab-active,.xft-subtab.xft-tab-active:hover{background:hsl(var(--xft-secondary));color:hsl(var(--xft-fg));font-weight:600}',
      // right cluster of the sub-tab row: group select + Download button.
      // The AUTO margin lives on the wrapper, not the select, so hiding
      // the select (Album tab) never moves the Download button.
      '.xft-subr{margin-left:auto;display:flex;align-items:center;gap:6px}',
      '.xft-subr[hidden]{display:none}',
      '.xft-dlbtn{height:22px;min-width:70px;padding:0 10px;font-size:11px;text-align:center}',
      '.xft-dlbar{padding:8px 10px;border-bottom:1px solid hsl(var(--xft-border));background:hsl(var(--xft-muted));display:flex;flex-direction:column;gap:6px}',
      '.xft-dlbar[hidden]{display:none}',
      '.xft-dltop{display:flex;align-items:center;gap:6px;min-width:0}',
      '.xft-dlname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}',
      '.xft-dlspd{color:hsl(var(--xft-muted-fg));font-variant-numeric:tabular-nums;font-size:11px;white-space:nowrap}',
      '.xft-dlstop{height:22px;padding:0 8px;font-size:11px}',
      '.xft-dlprogrow{display:flex;align-items:center;gap:8px}',
      '.xft-dlprog{flex:1;height:6px;border-radius:99px;background:hsl(var(--xft-border));overflow:hidden}',
      '.xft-dlprog>i{display:block;height:100%;width:0;background:hsl(var(--xft-ring));border-radius:99px;transition:width .25s}',
      '.xft-dlpct{width:34px;text-align:right;font-variant-numeric:tabular-nums;font-size:11px;color:hsl(var(--xft-muted-fg));flex:none}',
      '.xft-dlstats{display:flex;gap:12px;color:hsl(var(--xft-muted-fg));font-variant-numeric:tabular-nums;font-size:11px;white-space:nowrap;overflow:hidden}',
      '.xft-dl-ok{color:hsl(142 60% 45%)}',
      '.xft-dl-bad{color:hsl(var(--xft-destructive))}',
      // FIXED height (not max-height): rows appear/disappear every tick
      // during a run and failures trim to the last 4 at the end — a
      // content-sized box would pump the dashboard (and the grid below
      // it) up and down for the whole download.
      '.xft-dlrows{display:flex;flex-direction:column;gap:2px;height:132px;overflow-y:auto;scrollbar-width:thin;margin-top:2px}',
      '.xft-dlrows[hidden]{display:none}',
      '.xft-dlrow{display:flex;align-items:center;gap:8px;min-width:0;font-size:11px;line-height:18px}',
      '.xft-dlrowname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:hsl(var(--xft-fg))}',
      '.xft-dlrowbar{width:56px;height:4px;border-radius:99px;background:hsl(var(--xft-border));overflow:hidden;flex:none}',
      '.xft-dlrowbar>b{display:block;height:100%;width:0;background:hsl(var(--xft-ring));border-radius:99px}',
      '.xft-dlrowpct{width:30px;text-align:right;font-variant-numeric:tabular-nums;color:hsl(var(--xft-muted-fg));flex:none}',
      '.xft-dlrowmeta{width:72px;text-align:right;font-variant-numeric:tabular-nums;color:hsl(var(--xft-muted-fg));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:none}',
      '.xft-dlrow-bad .xft-dlrowname,.xft-dlrow-bad .xft-dlrowpct,.xft-dlrow-bad .xft-dlrowmeta{color:hsl(var(--xft-destructive))}',
      '.xft-dlrow-bad .xft-dlrowbar>b{background:hsl(var(--xft-destructive))}',
      '.xft-dlzip .xft-dlprog>i{width:100%;background:linear-gradient(90deg,transparent,hsl(var(--xft-ring)),transparent);background-size:200% 100%;animation:xft-dlslide 1.1s linear infinite}',
      '@keyframes xft-dlslide{from{background-position:200% 0}to{background-position:-200% 0}}',
      '.xft-dl-run{background:hsl(var(--xft-ring)/.18)!important;border-color:hsl(var(--xft-ring))!important}',
      // ---- button: float (0.34) — replaces the .xft-jumps wrapper. Each
      // floating button anchors itself to a corner of its containing block
      // (the panel), 10px in from the side and 14px from the top/bottom
      // edge — the wrapper's old insets. --xft-float-off is written by
      // uiButton's floatOffset: it moves the button away from its anchored
      // top/bottom edge (the stacking axis) so two floating buttons stack
      '.xft-btn[data-xft-float]{position:absolute;z-index:5}',
      '.xft-btn[data-xft-float=bottom-end]{right:10px;bottom:calc(14px + var(--xft-float-off,0px))}',
      '.xft-btn[data-xft-float=bottom-start]{left:10px;bottom:calc(14px + var(--xft-float-off,0px))}',
      '.xft-btn[data-xft-float=top-end]{right:10px;top:calc(14px + var(--xft-float-off,0px))}',
      '.xft-btn[data-xft-float=top-start]{left:10px;top:calc(14px + var(--xft-float-off,0px))}',
      '.xft-jumpbtn{width:32px;height:32px;padding:0;font-size:15px;line-height:1;border-radius:8px;box-shadow:0 2px 8px hsl(240 10% 3.9%/.25)}',
      // group headers: label + hairline filler; the fixed heights (30/24)
      // are the virtual grid's headH/subH inputs — keep CSS and
      // layoutMetrics in sync if these change
      '.xft-ghead{display:flex;align-items:center;gap:8px;height:30px;user-select:none}',
      '.xft-ghead.xft-gjump{cursor:pointer}',
      '.xft-glabel{font-size:12px;font-weight:600;color:hsl(var(--xft-fg));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:70%}',
      '.xft-gline{flex:1 1 auto;border-top:1px solid hsl(var(--xft-border))}',
      // video-tile hover keeps the centre crop (cover): switching to
      // contain on hover made a portrait poster shrink and pop (0.32.2)
      '.xft-vfit .xft-vslot img{max-width:none;max-height:none;width:auto;height:auto}',
      '.xft-vfit .xft-vslot{overflow:auto}',
      '.xft-galbum .xft-glabel{max-width:none;color:hsl(var(--xft-fg));text-decoration:none}',
      '.xft-galbum .xft-glabel:hover{text-decoration:underline}',
      '.xft-gicon{flex:none;width:16px;height:16px;border-radius:3px;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:hsl(var(--xft-primary-fg));background:hsl(var(--xft-primary))}',
      '.xft-gicon img{width:16px;height:16px;object-fit:contain;display:block}',
      '.xft-gcount{flex:none;font-size:10px;font-weight:600;color:hsl(var(--xft-accent-fg));background:hsl(var(--xft-accent));border-radius:9999px;padding:1px 7px}',
      // per-album Download album: compact ghost button at the header's right
      // end — matches the sub-tab control heights, not a fat square
      '.xft-ghead .xft-dlhead{flex:none;height:20px;padding:0 8px;margin-left:0;font-size:11px;line-height:1;border-radius:5px;background:transparent;border-color:hsl(var(--xft-border));color:hsl(var(--xft-muted-fg));white-space:nowrap}',
      '.xft-ghead .xft-dlhead:hover{background:hsl(var(--xft-accent));border-color:hsl(var(--xft-accent));color:hsl(var(--xft-accent-fg))}',
      '.xft-gsub{height:24px;padding-left:14px}',
      '.xft-gsub .xft-glabel{font-weight:500;font-size:11px;color:hsl(var(--xft-muted-fg))}',
      '.xft-linksbar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid hsl(var(--xft-border))}',
      '.xft-linksbar[hidden]{display:none}',
      // shadcn Input
      '.xft-linksbar input[type=search]{flex:1;min-width:0;height:26px;border:1px solid hsl(var(--xft-input));border-radius:calc(var(--xft-radius) - 4px);padding:0 8px;font-size:12px;font-family:var(--xft-font);line-height:normal;background:transparent;color:hsl(var(--xft-fg))}',
      '.xft-linksbar input[type=search]::placeholder{color:hsl(var(--xft-muted-fg))}',
      '.xft-linksbar input[type=search]:focus-visible{outline:2px solid transparent;border-color:hsl(var(--xft-ring));box-shadow:0 0 0 2px hsl(var(--xft-ring)/.25)}',
      '.xft-filter{position:relative}',
      // ---- body / grid ----
      '.xft-body{overflow-y:auto;flex:1;padding:8px 10px;scrollbar-width:thin;scrollbar-color:hsl(var(--xft-border)) transparent;overscroll-behavior:contain}',
      '.xft-body::-webkit-scrollbar{width:8px}',
      '.xft-body::-webkit-scrollbar-thumb{background:hsl(var(--xft-muted));border-radius:4px}',
      // windowed grid: the spacer holds the EXACT total height; only
      // windowed entries are in the DOM, positioned by transform at their
      // computed offsets (layoutMetrics)
      '.xft-vrows{position:relative}',
      '.xft-vrows>*{position:absolute;left:0;right:0;top:0}',
      '.xft-vrow{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}',
      '.xft-hq-top{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;opacity:0;transition:opacity .35s ease;z-index:2;pointer-events:none}',
      '.xft-cell .xft-hq-top{object-fit:cover}',
      '.xft-hq-top.xft-hq-on{opacity:1}',
      '.xft-cell{position:relative;aspect-ratio:1;overflow:hidden;border:1px solid hsl(var(--xft-border));border-radius:calc(var(--xft-radius) - 2px);cursor:zoom-in;background:hsl(var(--xft-muted));padding:0;transition:box-shadow .15s}',
      '.xft-cell:hover{box-shadow:0 0 0 2px hsl(var(--xft-ring)/.35)}',
      '.xft-cell img,.xft-cell video{width:100%;height:100%;object-fit:cover;display:block}',
      // video thumbs: no fetch — a muted gradient tile with the play badge
      '.xft-cell .xft-vtile{width:100%;height:100%;background:linear-gradient(160deg,hsl(var(--xft-muted)),hsl(var(--xft-muted-fg)/.14));display:flex;align-items:center;justify-content:center;position:relative}',
      // the video play marker is the .xft-cell-badge chip — do not add a second one here
      // caption on a SOLID dark strip (0.31): the old transparent-to-dark gradient left the text over bright image areas below 4.5:1
      '.xft-cell-label{position:absolute;left:0;right:0;bottom:0;background:hsl(240 10% 3.9%/.86);color:hsl(0 0% 98%);font-size:10px;padding:2px 5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}',
      // shadcn Badge (secondary) for the play marker
      // the play chip is centred (0.31): the top-right corner belongs to
      // the selection checkbox. Scoped under .xft-cell since 0.37.0: the
      // badges are uiBadge (xft-badge chip chrome) and these rules must win
      '.xft-cell .xft-cell-badge{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:32px;height:32px;padding:0;line-height:normal;display:flex;align-items:center;justify-content:center;background:hsl(240 10% 3.9%/.72);color:hsl(0 0% 98%);border-radius:9999px;font-size:16px;pointer-events:none}',
      '.xft-cell .xft-cell-badge.xft-badge-album{top:4px;left:4px;transform:none;width:auto;height:auto;display:block;padding:1px 7px;font-size:10px;font-weight:500;line-height:inherit}',
      '.xft-selbox{position:absolute;top:4px;right:4px;z-index:2;width:16px;height:16px;margin:0;cursor:pointer;opacity:0;transition:opacity .12s}',
      '.xft-cell:hover .xft-selbox,.xft-cell.xft-sel .xft-selbox{opacity:1}',
      '.xft-cell.xft-sel{box-shadow:inset 0 0 0 2px hsl(var(--xft-primary)),0 0 0 2px hsl(var(--xft-primary))}',
      '.xft-badge-album{top:4px;left:4px;right:auto;background:hsl(var(--xft-ring)/.55)}',
      '.xft-album-tile{flex-direction:column;gap:2px}',
      // album tile face (0.42.0): host chip top-left, state block centred
      '.xft-album-host{position:absolute;top:5px;left:5px;display:flex;align-items:center;gap:3px;max-width:calc(100% - 10px);padding:1px 7px;font-size:10px;font-weight:600;color:hsl(var(--xft-muted-fg));background:hsl(var(--xft-muted)/.92);border-radius:9999px;white-space:nowrap;overflow:hidden;pointer-events:none}',
      '.xft-album-host .xft-text{overflow:hidden;text-overflow:ellipsis}',
      // the loaded favicon must stay an icon: the tile media rule
      // (.xft-vtile img = 100% x 100%) outranks .xft-lico and blew the chip
      // up to the whole tile on a real host (0.42.1)
      '.xft-album-host .xft-lico{flex:none;width:12px;height:12px;object-fit:contain}',
      '.xft-album-fail{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;font-weight:600;color:hsl(var(--xft-muted-fg))}',
      '.xft-album-fail[hidden],.xft-album-count[hidden],.xft-spinner[hidden]{display:none}',
      '.xft-album-count{font-size:11px;font-weight:600;color:hsl(var(--xft-muted-fg));background:hsl(var(--xft-muted));border-radius:9999px;padding:2px 10px}',
      '.xft-broken{opacity:.15;filter:grayscale(1)}',
      // stalled: origin is burst-failing — the slot is HELD while a
      // background ladder rechecks; visually distinct from shimmer
      // (loading) and the broken-link placeholder (gone): muted, breathing, retry hint
      '.xft-cell.xft-stalled{opacity:.45;animation:xft-skel-pulse 1.6s ease-in-out infinite}',
      '.xft-cell.xft-stalled::before{content:"";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding-right:48px;pointer-events:none;background:hsl(var(--xft-muted-fg)) calc(50% - 24px) center/14px no-repeat;-webkit-mask:var(--xft-i-refresh) calc(50% - 24px) center/14px no-repeat;mask:var(--xft-i-refresh) calc(50% - 24px) center/14px no-repeat}',
      // the caption is a real uiText in a .xft-frame-note overlay (0.37.0,
      // uiMediaFrame creates it on entering stalled / broken and removes it
      // on leaving) — not CSS content; the rules below keep the old ::after box
      '.xft-frame-note{display:none}',
      '.xft-cell .xft-frame-note{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding-left:48px;font-size:11px;font-weight:500;white-space:nowrap;color:hsl(var(--xft-muted-fg));pointer-events:none}',
      '.xft-cell.xft-broken .xft-frame-note{padding-left:56px}',
      // a dead link renders as an explicit placeholder, never a black void
      '.xft-cell.xft-broken,.xft-vthumb.xft-broken{background:hsl(var(--xft-muted))}',
      '.xft-cell.xft-broken::before{content:"";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding-right:56px;pointer-events:none;background:hsl(var(--xft-muted-fg)) calc(50% - 28px) center/14px no-repeat;-webkit-mask:var(--xft-i-alert) calc(50% - 28px) center/14px no-repeat;mask:var(--xft-i-alert) calc(50% - 28px) center/14px no-repeat}',
      '.xft-vthumb.xft-broken::after{content:"";position:absolute;inset:0;background:hsl(0 0% 98%/.7) center/16px no-repeat;-webkit-mask:var(--xft-i-alert) center/16px no-repeat;mask:var(--xft-i-alert) center/16px no-repeat}',
      // ---- links table ----
      '.xft-lrow{display:grid;grid-template-columns:170px 1fr;gap:8px;align-items:baseline;padding:3px 0;border-bottom:1px solid hsl(var(--xft-border)/.5)}',
      '.xft-lrow-first{padding-top:6px}',
      '.xft-lcell-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;color:hsl(var(--xft-fg));font-weight:500;background:none}',
      '.xft-lcell-label:hover,.xft-lcell-label:focus-visible{text-decoration:underline;text-underline-offset:2px;color:hsl(var(--xft-primary))}',
      '.xft-lcell-link{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;display:flex;align-items:center;gap:6px}',
      '.xft-lcell-link a{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}',
      '.xft-lico{flex:none;width:14px;height:14px;object-fit:contain}',
      '.xft-lcopy{flex:none;height:20px;padding:0 7px;font-size:10px;line-height:1}',
      '.xft-lcell-link a{color:hsl(var(--xft-muted-fg));text-decoration:none}',
      '.xft-lcell-link a:hover{color:hsl(var(--xft-fg));text-decoration:underline;text-underline-offset:2px}',
      '.xft-empty{padding:12px 0;color:hsl(var(--xft-muted-fg))}',
      // ---- popover ----
      '.xft-fpop{position:absolute;top:calc(100% + 6px);right:0;min-width:200px;max-width:280px;max-height:280px;overflow:auto;scrollbar-width:thin;background:hsl(var(--xft-popover));border:1px solid hsl(var(--xft-border));border-radius:calc(var(--xft-radius) - 2px);box-shadow:0 8px 30px hsl(240 10% 3.9%/.22);padding:6px;z-index:20}',
      '.xft-fpop-head{display:flex;gap:6px;padding:2px 2px 6px;border-bottom:1px solid hsl(var(--xft-border)/.6);margin-bottom:4px}',
      '.xft-fpop-head .xft-btn{height:22px;padding:0 8px;font-size:11px;background:transparent;color:hsl(var(--xft-muted-fg))}',
      '.xft-fpop label{display:flex;align-items:center;gap:6px;padding:3px 5px;border-radius:calc(var(--xft-radius) - 4px);font-size:11px;color:hsl(var(--xft-fg));cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.xft-fpop label:hover{background:hsl(var(--xft-accent))}',
      '.xft-fpop label span{overflow:hidden;text-overflow:ellipsis}',
      // ---- notice / settings ----
      '.xft-note{padding:6px 10px;border-top:1px solid hsl(var(--xft-border));color:hsl(32 95% 30%);background:hsl(38 92% 50%/.14);font-size:11px}',
      '.xft-note[hidden]{display:none}',
      '.xft-settings{padding:8px;border-bottom:1px solid hsl(var(--xft-border))}',
      '.xft-settings[hidden]{display:none}',
      // two-column grid (0.31): the old fixed 150px label column wrapped most labels at narrow panel widths
      '.xft-set-row{display:grid;grid-template-columns:minmax(120px,42%) minmax(0,1fr);align-items:center;gap:8px;margin:4px 0;font-size:11px;color:hsl(var(--xft-fg))}',
      // ---- AI chat tab ----
      '.xft-ai{display:flex;flex-direction:column;gap:8px;height:100%}',
      '.xft-ai-cfg{display:flex;flex-direction:column;gap:2px;padding:8px;border:1px solid hsl(var(--xft-border));border-radius:var(--xft-radius);background:hsl(var(--xft-muted))}',
      '.xft-ai-cfg[hidden]{display:none}',
      '.xft-ai-hint{font-size:10px;color:hsl(var(--xft-muted-fg));margin:6px 0 2px}',
      '.xft-ai-ctxrow{display:flex;align-items:center;gap:8px;justify-content:space-between;font-size:11px;color:hsl(var(--xft-muted-fg))}',
      '.xft-ai-log{display:flex;flex-direction:column;gap:6px;overflow-y:auto;flex:1 1 auto;min-height:80px;padding:8px;border:1px solid hsl(var(--xft-border));border-radius:var(--xft-radius);background:hsl(var(--xft-bg))}',
      '.xft-ai-send{flex:0 0 44px;width:44px;height:48px;min-width:44px;font-size:14px;line-height:1;padding:0}',
      '.xft-ai-testmsg{font-size:11px;color:hsl(var(--xft-muted-fg))}',
      '.xft-ai-testbad{color:hsl(0 62% 60%)}',
      '.xft-ai-empty{color:hsl(var(--xft-muted-fg));font-size:12px;padding:8px}',
      '.xft-ai-m{max-width:88%;padding:6px 10px;border-radius:calc(var(--xft-radius) - 2px);font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-word}',
      '.xft-ai-user{align-self:flex-end;background:hsl(var(--xft-primary)/.15);border:1px solid hsl(var(--xft-primary)/.35)}',
      '.xft-ai-asst{align-self:flex-start;background:hsl(var(--xft-muted))}',
      '.xft-ai-err{align-self:flex-start;background:hsl(0 62% 45%/.12);border:1px solid hsl(0 62% 45%/.4);color:hsl(0 70% 75%)}',
      '.xft-ai-note{align-self:center;background:none;border:none;color:var(--xft-mut);font-size:11px;font-style:italic;padding:2px 6px}',
      '.xft-ai-pend{opacity:.6}',
      '.xft-ai-asst p{margin:0 0 6px}.xft-ai-asst p:last-child{margin-bottom:0}',
      '.xft-ai-asst h2,.xft-ai-asst h3,.xft-ai-asst h4{margin:8px 0 4px;font-size:13px;line-height:1.3}',
      '.xft-ai-asst h2{font-size:14px}.xft-ai-asst h3{font-size:13px}.xft-ai-asst h4{font-size:12px}',
      '.xft-ai-asst ul,.xft-ai-asst ol{margin:0 0 6px;padding-left:18px}',
      '.xft-ai-asst li{margin:2px 0}',
      '.xft-ai-asst blockquote{margin:0 0 6px;padding:2px 10px;border-left:3px solid hsl(var(--xft-border));color:hsl(var(--xft-muted-fg))}',
      '.xft-ai-asst hr{border:none;border-top:1px solid hsl(var(--xft-border));margin:8px 0}',
      '.xft-ai-asst a{color:hsl(var(--xft-ring));text-decoration:underline;word-break:break-all}',
      '.xft-ai-icode{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;background:hsl(var(--xft-bg));border:1px solid hsl(var(--xft-border));border-radius:4px;padding:1px 4px}',
      '.xft-ai-code{margin:0 0 6px;padding:8px 10px;background:hsl(var(--xft-bg));border:1px solid hsl(var(--xft-border));border-radius:calc(var(--xft-radius) - 2px);overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.45;white-space:pre}',
      '.xft-ai-asst .xft-ai-code:last-child{margin-bottom:0}',
      '.xft-ai-quick{display:flex;gap:6px;flex-wrap:wrap}',
      '.xft-ai-bar{display:flex;gap:6px;align-items:flex-end}',
      '.xft-ai-input{flex:1;min-width:0;resize:vertical;font:inherit;font-size:12px;line-height:1.4;padding:6px 8px;color:hsl(var(--xft-fg));background:hsl(var(--xft-bg));border:1px solid hsl(var(--xft-input));border-radius:calc(var(--xft-radius) - 2px)}',
      '.xft-ai-input:focus-visible{outline:2px solid transparent;border-color:hsl(var(--xft-ring));box-shadow:0 0 0 2px hsl(var(--xft-ring)/.25)}',
      '.xft-set-row span{color:hsl(var(--xft-muted-fg));overflow-wrap:anywhere}',
      '.xft-set-row input{width:100%;min-width:0;height:24px;box-sizing:border-box;border:1px solid hsl(var(--xft-input));border-radius:calc(var(--xft-radius) - 4px);padding:0 6px;font-size:11px;background:transparent;color:hsl(var(--xft-fg))}',
      '.xft-set-row input.xft-set-check{width:16px;height:16px;justify-self:start;margin:0;padding:0}',
      '.xft-set-adv{margin-top:6px}',
      '.xft-set-adv>summary{cursor:pointer;font-size:11px;color:hsl(var(--xft-muted-fg));padding:4px 0;user-select:none}',
      '.xft-set-foot{display:flex;gap:8px;margin-top:8px}',
      '.xft-set-row input:focus-visible{outline:2px solid transparent;border-color:hsl(var(--xft-ring));box-shadow:0 0 0 2px hsl(var(--xft-ring)/.25)}',
      // ---- viewer (always dark media surface, independent of theme) ----
      // three stacked rows pinned from the TOP (0.31): a centred stack moved
      // the bar and filmstrip by a few px whenever the bar's text wrapped
      // differently between items. inset:0 stops at the body scrollbar, so
      // the width is 100vw to cover the whole viewport.
      '#xft-viewer{position:fixed;inset:0 auto auto 0;width:100vw;min-height:100vh;background:hsl(240 10% 3.9%/.94);font-family:var(--xft-font);z-index:10000;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:12px;padding:8px 0;box-sizing:border-box}',
      '#xft-viewer iframe{width:min(92vw,1120px);aspect-ratio:16/9;max-height:80vh;border:0;border-radius:calc(var(--xft-radius) - 2px);background:#000}',
      // every viewer media sits in ONE fixed-size slot: no size popping
      // between items; shimmer until loaded
      '.xft-vslot{position:relative;height:min(80vh,calc(100vh - 160px));width:min(92vw,1120px);display:flex;align-items:center;justify-content:center;background:#000;border-radius:calc(var(--xft-radius) - 2px);overflow:hidden}',
      // fixed-height media stage: paging must not move bar/filmstrip
      '.xft-vstage{height:min(80vh,calc(100vh - 160px));width:min(92vw,1120px);display:flex;align-items:center;justify-content:center}',
      // image slot: narrow placeholder box while loading; JS sets the
      // exact aspect width on load (markMediaLoaded / openViewerAt)
      '.xft-vslot.xft-vimg{width:min(45vh,420px)}',
      '.xft-vslot img,.xft-vslot video{max-width:100%;max-height:100%;object-fit:contain}',
      // media renders PROGRESSIVELY while loading (no opacity gate): a
      // progressive JPEG paints blurry-then-sharp on its own — a real
      // blur-up with zero extra requests (hosts offer no tiny-image URLs)
      // reveal-on-load (lazy-load style): while an image streams, it stays
      // hidden inside its shimmer skeleton (no progressive part-by-part
      // painting); when it loads, it fades in sharp as a whole. Cached
      // images are already .xft-ok at build → render instantly.
      '.xft-cell img,.xft-vthumb img,.xft-vslot img{opacity:0;filter:blur(6px);transition:opacity .35s ease,filter .35s ease}',
      '.xft-cell img.xft-ok,.xft-vthumb img.xft-ok,.xft-vslot img.xft-ok{opacity:1;filter:blur(0)}',
      // tiles and video thumbs still pop on build (no progressive paint)
      '.xft-cell video,.xft-cell .xft-vtile{animation:xft-pop .3s ease-out both}',
      // skeleton: bright sweeping band + soft breathing base — strong
      // enough to read as animation, not a static tint
      '.xft-cell.xft-loading,.xft-vslot.xft-loading,.xft-embed-host.xft-loading{animation:xft-skel-pulse 1.6s ease-in-out infinite}',
      '.xft-cell.xft-loading::after,.xft-vslot.xft-loading::after,.xft-embed-host.xft-loading::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 20%,hsl(0 0% 98%/.20) 46%,hsl(0 0% 98%/.28) 50%,hsl(0 0% 98%/.20) 54%,transparent 80%);animation:xft-shimmer 1.1s linear infinite}',
      '@keyframes xft-shimmer{from{transform:translateX(-100%)}to{transform:translateX(100%)}}',
      '@keyframes xft-pop{from{opacity:0;transform:scale(.97)}to{opacity:1;transform:scale(1)}}',
      '@keyframes xft-skel-pulse{0%,100%{background-color:hsl(240 6% 16%)}50%{background-color:hsl(240 6% 20%)}}',
      // AFTER the loading rules on purpose: a cell that is both loading
      // and dying must fade out, not keep shimmering (same specificity,
      // source order wins)
      '.xft-cell.xft-out{animation:xft-out .22s ease-in both;pointer-events:none}',
      '@keyframes xft-out{to{opacity:0;transform:scale(.9)}}',
      '@media (prefers-reduced-motion: reduce){html:not(.xft-anim-force) .xft-cell.xft-loading::after,html:not(.xft-anim-force) .xft-vslot.xft-loading::after,html:not(.xft-anim-force) .xft-embed-host.xft-loading::after{animation:none}html:not(.xft-anim-force) .xft-cell.xft-stalled{animation:none}html:not(.xft-anim-force) .xft-cell.xft-loading,html:not(.xft-anim-force) .xft-vslot.xft-loading,html:not(.xft-anim-force) .xft-embed-host.xft-loading{animation:none}html:not(.xft-anim-force) .xft-cell img,html:not(.xft-anim-force) .xft-cell video,html:not(.xft-anim-force) .xft-cell .xft-vtile{animation:none;transition:none}html:not(.xft-anim-force) .xft-vthumb img,html:not(.xft-anim-force) .xft-vslot img{transition:none}html:not(.xft-anim-force) .xft-spinner,html:not(.xft-anim-force) #xft-viewer,html:not(.xft-anim-force) .xft-settings,html:not(.xft-anim-force) .xft-cell.xft-out{animation:none}}',
      // embed viewer box is sized BEFORE the video arrives (sign round-trip
      // + metadata load would otherwise grow the box from zero and pop)
      '.xft-embed-host{position:relative;display:flex;align-items:center;justify-content:center;width:min(92vw,1120px);aspect-ratio:16/9;max-height:80vh;border-radius:calc(var(--xft-radius) - 2px);background:#000;overflow:hidden}',
      '#xft-viewer .xft-embed-host video{width:100%;height:100%;object-fit:contain;display:block;background:#000}',
      '#xft-viewer .xft-embed-host iframe{width:100%;height:100%;border:0;background:#000}',
      '.xft-viewer-bar{display:flex;gap:8px;align-items:center;color:hsl(0 0% 98%);font-size:12px;height:28px;flex:none;white-space:nowrap;max-width:98vw;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
      '#xft-viewer .xft-btn{background:hsl(240 5% 20%/.85);color:hsl(0 0% 98%);border-color:hsl(240 5% 32%)}',
      '#xft-viewer .xft-btn:hover{background:hsl(240 5% 28%);color:hsl(0 0% 98%)}',
      '#xft-viewer .xft-btn:disabled{opacity:.4}',
      '.xft-viewer-strip{display:flex;gap:6px;overflow-x:auto;max-width:94vw;padding:4px;scrollbar-width:thin}',
      '.xft-vthumb{flex:0 0 72px;width:72px;height:72px;border:2px solid transparent;border-radius:calc(var(--xft-radius) - 4px);overflow:hidden;cursor:pointer;background:hsl(240 5% 12%);position:relative;padding:0}',
      '.xft-vthumb img,.xft-vthumb video{width:100%;height:100%;object-fit:cover;display:block;opacity:.7;transition:opacity .15s}',
      '.xft-vthumb:hover img,.xft-vthumb:hover video{opacity:1}',
      // the open item's thumb: a 2px outline that survives the .7->1 opacity step
      '.xft-vthumb-active{border-color:hsl(0 0% 98%);outline:2px solid hsl(28 92% 55%);outline-offset:1px}',
      '.xft-vthumb-active img,.xft-vthumb-active video{opacity:1}',
      '.xft-vtile img{width:100%;height:100%;object-fit:cover;display:block}',
      // ---- sorted clones / misc (host-page surface) ----
      'article.xf-fetched{border:1px solid hsl(var(--xft-border)/.6);border-radius:var(--xft-radius);margin:8px 0;padding:8px 12px;background:transparent}',
      '.xft-clone-head{font-size:11px;color:hsl(var(--xft-muted-fg));margin-bottom:6px}',
      '.xft-show-more{display:block;margin:8px auto}',
      '.xft-sort-marker{display:none}',
      '.xft-pulse{outline:3px solid transparent;animation:xftpulse 1.6s ease-out 2}',
      '@keyframes xftpulse{0%{outline-color:hsl(38 92% 50%)}100%{outline-color:transparent}}',
      '#xft-sort-btn{margin-left:4px;cursor:pointer}',
      // ---- per-post replies table (host-page surface) ----
      // Host surface sits on the SITE's background, not the panel's — never
      // paint text with --xft-* palette tokens here (they key off OS scheme
      // and vanish when it disagrees with the site theme, e.g. dark site +
      // dark tokens made hover text near-black). Derive from currentColor
      // (page text color, contrasts by construction); links keep UA blue.
      '.xft-rbtn{display:block;width:100%;margin:8px 0 0;padding:6px 10px;cursor:pointer;font-size:12px;color:inherit;opacity:.75;background:transparent;border:1px solid color-mix(in srgb,currentColor 35%,transparent);border-radius:var(--xft-radius)}',
      '.xft-rbtn:hover{opacity:1;border-color:color-mix(in srgb,currentColor 80%,transparent)}',
      '.xft-rwrap{margin:8px 0 2px;border:1px solid color-mix(in srgb,currentColor 35%,transparent);border-radius:var(--xft-radius);overflow:hidden;font-size:12px;color:inherit}',
      '.xft-rwrap[hidden]{display:none!important}',
      '.xft-rrow{display:grid;grid-template-columns:72px 132px 1fr;gap:8px;padding:6px 10px;align-items:baseline}',
      '.xft-rrow+.xft-rrow{border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}',
      '.xft-rrow:not(.xft-rhead):nth-child(even){background:color-mix(in srgb,currentColor 5%,transparent)}',
      '.xft-rhead{background:color-mix(in srgb,currentColor 9%,transparent);color:inherit;font-weight:600;font-size:11px;letter-spacing:.02em}',
      '.xft-rwrap a{text-decoration:underline}',
      '.xft-rnum{white-space:nowrap}',
      '.xft-rdate{color:inherit;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.xft-rsnip{min-width:0;word-break:break-word;color:inherit}',
      '.xft-rload{padding:8px 10px;color:inherit;opacity:.7}',
      // torrent-search bar and strip (0.43.0): the replies look (bar + boxed
      // table, all colours from currentColor), one block per code
      '.xft-sukbtn{display:flex;align-items:center;gap:6px}',
      '.xft-sukbtn span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.xft-suk-h{display:flex;align-items:center;gap:8px;padding:6px 10px;font-weight:600}',
      '.xft-suk-st{font-weight:400;opacity:.75}',
      '.xft-suk-h .xft-spinner{width:14px;height:14px}',
      '.xft-suk-code+.xft-suk-code{border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}',
      // magnet first (left), then the name taking the free width (one line, an
      // ellipsis past it), then size / date / numbers packed against the names
      '.xft-suk .xft-rrow{grid-template-columns:28px minmax(0,1fr) 62px 84px 24px 24px 28px;gap:8px;align-items:center}',
      '.xft-suk .xft-tcell{min-width:0}',
      // the number columns read right-aligned, in the head as in the rows
      '.xft-suk .xft-tcell:nth-child(n+3){text-align:right;white-space:nowrap}',
      // every row is a fixed 28px, so the table is capped at the head plus
      // exactly five data rows (6 x 28px); the head stays put while the rest
      // scrolls
      '.xft-suk .xft-rrow{height:28px;box-sizing:border-box;padding:4px 10px}',
      '.xft-suk .xft-rtable{max-height:168px;overflow-y:auto}',
      '.xft-suk .xft-rhead{position:sticky;top:0;z-index:1}',
      '.xft-suk .xft-rrow:not(.xft-rhead) .xft-tcell:nth-child(n+3){opacity:.8}',
      '.xft-suk-t{display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;word-break:normal;overflow-wrap:normal}',
      '.xft-suk-mag{display:inline-flex}',
      '.xft-suk-mag svg{width:14px;height:14px}',
      '.xft-rmore{display:block;padding:5px 10px;font-size:11px;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent)}',
      '@media (prefers-reduced-motion:reduce){html:not(.xft-anim-force) #xft-panel,html:not(.xft-anim-force) .xft-btn,html:not(.xft-anim-force) #xft-edge-btn,html:not(.xft-anim-force) .xft-cell{transition:none}html:not(.xft-anim-force) .xft-pulse{animation:none}html:not(.xft-anim-force) .xft-hq-top{transition:none}html:not(.xft-anim-force) .xft-dlzip .xft-dlprog>i{animation:none;background:hsl(var(--xft-ring))}html:not(.xft-anim-force) .xft-dlprog>i{transition:none}}',
      // ---- uiButton: variants + sizes (0.34). tab / subtab / host carry no
      // rules of their own: their legacy classes (xft-tab, xft-subtab, the
      // forum's button classes) already style them
      '.xft-btn.xft-v-outline{background:transparent;border-color:hsl(var(--xft-border));color:hsl(var(--xft-fg))}',
      '.xft-btn.xft-v-outline:hover{background:hsl(var(--xft-accent));color:hsl(var(--xft-accent-fg))}',
      '.xft-btn.xft-v-ghost{background:transparent;border-color:transparent;color:hsl(var(--xft-muted-fg))}',
      '.xft-btn.xft-v-ghost:hover{background:hsl(var(--xft-accent));color:hsl(var(--xft-accent-fg))}',
      '.xft-btn.xft-v-primary{background:hsl(var(--xft-primary));color:hsl(var(--xft-primary-fg))}',
      '.xft-btn.xft-v-primary:hover{background:hsl(var(--xft-primary)/.85);color:hsl(var(--xft-primary-fg))}',
      '.xft-btn.xft-v-destructive{background:hsl(var(--xft-destructive));color:hsl(var(--xft-primary-fg))}',
      '.xft-btn.xft-v-destructive:hover{background:hsl(var(--xft-destructive)/.85);color:hsl(var(--xft-primary-fg))}',
      '.xft-btn.xft-v-inverse{background:hsl(var(--xft-fg));color:hsl(var(--xft-bg))}',
      '.xft-btn.xft-v-inverse:hover{background:hsl(var(--xft-fg)/.85);color:hsl(var(--xft-bg))}',
      '.xft-btn.xft-size-xs{height:20px}.xft-btn.xft-size-sm{height:22px}.xft-btn.xft-size-md{height:26px}.xft-btn.xft-size-lg{height:32px}.xft-btn.xft-size-xl{height:48px}',
      '.xft-btn.xft-size-xs.xft-btn-icon{width:20px}.xft-btn.xft-size-sm.xft-btn-icon{width:22px}.xft-btn.xft-size-md.xft-btn-icon{width:26px}.xft-btn.xft-size-lg.xft-btn-icon{width:32px}.xft-btn.xft-size-xl.xft-btn-icon{width:48px}',
      // ---- uiTextInput / uiTextArea (0.35.0): the legacy rules above key on
      // input[type=search], .xft-set-row input and .xft-ai-input
      '.xft-input.xft-grow{flex:1 1 auto}.xft-ai-input.xft-grow{flex:1 1 auto}',
      // ---- uiText (0.34): any displayed string that is not another
      // component's label. One span, one text node, optional leading icon
      '.xft-text{display:inline;min-width:0}',
      '.xft-text.xft-tone-muted{color:hsl(var(--xft-muted-fg))}',
      '.xft-text.xft-tone-accent{color:hsl(var(--xft-accent-fg))}',
      '.xft-text.xft-tone-primary{color:hsl(var(--xft-primary))}',
      '.xft-text.xft-tone-destructive{color:hsl(var(--xft-destructive))}',
      '.xft-text.xft-tone-inverse{color:hsl(var(--xft-bg));background:hsl(var(--xft-fg))}',
      '.xft-text.xft-size-xs{font-size:10px}.xft-text.xft-size-sm{font-size:11px}.xft-text.xft-size-md{font-size:12px}.xft-text.xft-size-lg{font-size:13px}.xft-text.xft-size-xl{font-size:14px}',
      '.xft-text.xft-w-normal{font-weight:400}.xft-text.xft-w-medium{font-weight:500}.xft-text.xft-w-semibold{font-weight:600}.xft-text.xft-w-bold{font-weight:700}',
      '.xft-text.xft-num{font-variant-numeric:tabular-nums}',
      '.xft-text.xft-truncate{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.xft-text.xft-align-left{text-align:left}.xft-text.xft-align-center{text-align:center}.xft-text.xft-align-right{text-align:right}',
      '.xft-text.xft-grow{display:block;flex:1 1 auto}',
      // ---- uiBadge (0.34): shadcn-style chip; corner classes place it on a
      // positioned media frame
      '.xft-badge{display:inline-flex;align-items:center;gap:4px;height:16px;padding:0 6px;border-radius:9999px;font-size:10px;font-weight:600;line-height:1;white-space:nowrap;background:hsl(var(--xft-accent));color:hsl(var(--xft-accent-fg))}',
      '.xft-badge.xft-tone-primary{background:hsl(var(--xft-primary));color:hsl(var(--xft-primary-fg))}',
      '.xft-badge.xft-tone-destructive{background:hsl(var(--xft-destructive));color:hsl(var(--xft-primary-fg))}',
      '.xft-badge.xft-tone-inverse{background:hsl(var(--xft-fg));color:hsl(var(--xft-bg))}',
      '.xft-badge.xft-tone-muted{background:hsl(var(--xft-muted));color:hsl(var(--xft-muted-fg))}',
      '.xft-badge.xft-size-xs{height:14px;padding:0 5px}.xft-badge.xft-size-sm{height:16px}.xft-badge.xft-size-md{height:18px}.xft-badge.xft-size-lg{height:22px;padding:0 8px;font-size:11px}.xft-badge.xft-size-xl{height:26px;padding:0 10px;font-size:12px}',
      '.xft-badge.xft-corner-center{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%)}',
      '.xft-badge.xft-corner-start{position:absolute;top:4px;left:4px}',
      '.xft-badge.xft-corner-end{position:absolute;top:4px;right:4px}',
      // ---- uiLayout (0.34): a flex row or column
      '.xft-layout{display:flex;flex-direction:row;min-width:0}',
      '.xft-layout.xft-col{flex-direction:column}',
      '.xft-layout.xft-align-start{align-items:flex-start}.xft-layout.xft-align-center{align-items:center}.xft-layout.xft-align-end{align-items:flex-end}.xft-layout.xft-align-stretch{align-items:stretch}.xft-layout.xft-align-baseline{align-items:baseline}',
      '.xft-layout.xft-grow{flex:1 1 auto}',
      '.xft-layout.xft-scroll{overflow:auto}',
      // ---- uiProgress / uiProgressRow / uiNote / uiEmpty (0.36.0). The
      // legacy rules above style the download bar (xft-dlprog, xft-dlrow*,
      // xft-note, xft-empty); the generic classes add tone only. The header's
      // fetch text also wears the legacy class xft-progress (margin-right
      // 4px) — a TRACK with that class takes the margin back
      '.xft-progress.xft-dlprog,.xft-progress.xft-dlrowbar{margin-right:0}',
      '.xft-progress.xft-tone-destructive>.xft-progress-fill{background:hsl(var(--xft-destructive))}',
      '.xft-note.xft-tone-info{color:hsl(var(--xft-primary));background:hsl(var(--xft-primary)/.14)}',
      '.xft-note.xft-tone-error{color:hsl(var(--xft-destructive));background:hsl(var(--xft-destructive)/.14)}',
      // ---- uiTable (0.37.0): a host table has no colours of its own — the
      // forum's text colour flows in. The legacy rules above (xft-rrow,
      // xft-rhead, xft-rdate, xft-rsnip) style the replies widget
      '.xft-table.xft-table-host,.xft-table-host .xft-trow,.xft-table-host .xft-tcell{color:inherit}'
      ];
    }

