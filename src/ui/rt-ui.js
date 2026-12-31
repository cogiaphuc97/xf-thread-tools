// rt-ui: UI components: uiEl, uiIcon, uiSpinner, uiText, uiBadge, uiButton, uiLayout, uiProgress, uiProgressRow, uiNote, uiEmpty, uiTextInput, uiTextArea, uiCheckbox, uiField, uiCollapsible, uiTabs, uiMenu, uiEdgeTab, uiIconBox, uiMediaFrame, uiMedia, uiGroupHeader, uiLinkRow, uiTable, uiSurface, uiMessage, uiRichText, uiCaret, uiComposer — the only element-creation site; el.ui(patch) updates never rebuild nodes.
// Order-preserving slice of main()'s body — shares main() scope; no imports.
    // Contract (src/ui/CLAUDE.md): uiX(props) returns ONE element that
    // carries el.ui(patch). A patch names only the props that changed and
    // writes the DOM only where a value actually differs; child nodes are
    // never replaced (probes, the virtualizer and the download row cache hold
    // them). Call sites never write className / textContent / title / hidden /
    // disabled / style on a component element — they patch. `el.ui()` with no
    // argument returns the component's current props (a read, not a write).

    // ---- uiEl: the ONLY place that calls document.createElement ----
    // children: nodes, strings (text nodes) and arrays; null / undefined /
    // false are skipped
    function uiAppend(el, children) {
      for (const c of Array.isArray(children) ? children : [children]) {
        if (c === null || c === undefined || c === false) continue;
        if (Array.isArray(c)) { uiAppend(el, c); continue; }
        el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    function uiSetAttrs(el, attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v === null || v === undefined || v === false) el.removeAttribute(k);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    function uiEl(props) {
      const p = props || {};
      const el = document.createElement(p.tag || 'div');
      const st = { className: p.className || '' };
      if (st.className) el.className = st.className;
      uiSetAttrs(el, p.attrs || {});
      uiAppend(el, p.children);
      // ui: false = the caller installs its own ui() on this element (every
      // component does): the generic one would be allocated and thrown away,
      // which on a tile means three dead closures per cell (R15)
      if (p.ui === false) return el;
      el.ui = (patch) => {
        const q = patch || {};
        if ('className' in q && (q.className || '') !== st.className) { st.className = q.className || ''; el.className = st.className; }
        if (q.attrs) uiSetAttrs(el, q.attrs);
        // the generic element has no per-child state: a children patch is a
        // replacement by definition (components built on it patch instead)
        if ('children' in q) { el.replaceChildren(); uiAppend(el, q.children); }
      };
      return el;
    }

    // ---- uiIcon: Lucide outline icon ----
    // inline SVG outline sized by the button's font-size (1em box, .xft-i).
    // `name` and `size` (px) both patch in place: the svg node is kept and
    // only its paths / inline box change. The attributes are a fallback only:
    // host stylesheets override presentation attributes, so the `svg.xft-i`
    // rule in rt-uicss.js pins stroke/fill with !important. The one
    // createElementNS call of the script: an SVG element cannot come from uiEl
    function uiIcon(props) {
      const p = typeof props === 'string' ? { name: props } : (props || {});
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      el.setAttribute('viewBox', '0 0 24 24');
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke', 'currentColor');
      el.setAttribute('stroke-width', '2');
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('aria-hidden', 'true');
      el.setAttribute('focusable', 'false');
      el.classList.add('xft-i');
      el.innerHTML = LUCIDE[p.name] || '';
      const st = { name: p.name, size: p.size === undefined ? null : p.size };
      if (st.size !== null) { el.style.width = st.size + 'px'; el.style.height = st.size + 'px'; }
      el.ui = (patch) => {
        const q = typeof patch === 'string' ? { name: patch } : (patch || {});
        if ('name' in q && q.name !== st.name) { st.name = q.name; el.innerHTML = LUCIDE[q.name] || ''; }
        if ('size' in q && q.size !== st.size) {
          st.size = q.size === undefined ? null : q.size;
          if (st.size === null) { el.style.removeProperty('width'); el.style.removeProperty('height'); }
          else { el.style.width = st.size + 'px'; el.style.height = st.size + 'px'; }
        }
      };
      return el;
    }

    // ---- uiSpinner: fetch indicator (label is the tooltip) ----
    function uiSpinner(props) {
      const st = { label: null, hidden: false };
      const el = uiEl({ ui: false, tag: 'span', className: 'xft-spinner', attrs: { 'aria-hidden': 'true' } });
      el.ui = (patch) => {
        Object.assign(st, patch || {});
        if (st.label === null || st.label === undefined) el.removeAttribute('title'); else el.setAttribute('title', String(st.label));
        el.hidden = !!st.hidden;
      };
      el.ui(props || {});
      return el;
    }

    // ---- shared tone / size / weight class builder for text + badge ----
    function uiToneClasses(st, props) {
      const out = [];
      for (const k of props) {
        const v = st[k];
        if (v === null || v === undefined || v === false || v === 'default') continue;
        if (k === 'weight') out.push('xft-w-' + v);
        else if (k === 'numeric') { if (v) out.push('xft-num'); }
        else if (k === 'truncate') { if (v) out.push('xft-truncate'); }
        else if (k === 'grow') { if (v) out.push('xft-grow'); }
        else if (k === 'align') out.push('xft-align-' + v);
        else out.push('xft-' + k + '-' + v);
      }
      return out;
    }
    // one icon slot + one text node, both reused across patches. `state` is
    // { anchor, tn, icon, iconNode }: the icon node sits before `anchor`
    // (the text node, or the label span of a button); `next` carries the
    // props that changed (value, icon)
    function uiIconText(state, next) {
      const tn = state.tn;
      if ('value' in next) { const v = next.value === null || next.value === undefined ? '' : String(next.value); if (tn.nodeValue !== v) tn.nodeValue = v; }
      if ('icon' in next && next.icon !== state.icon) {
        if (state.iconNode && next.icon) state.iconNode.ui({ name: next.icon });
        else if (state.iconNode) { state.iconNode.remove(); state.iconNode = null; }
        if (!state.iconNode && next.icon) { state.iconNode = uiIcon(next.icon); state.anchor.parentNode.insertBefore(state.iconNode, state.anchor); }
        state.icon = next.icon;
      }
    }

    // ---- uiText: every displayed string that is not another component's label ----
    // value, icon, tone, size, weight, numeric, truncate, align, title, grow,
    // className (the legacy class a migrated element keeps: xft-dlname, ...)
    function uiText(props) {
      const p = props || {};
      const tn = document.createTextNode('');
      const el = uiEl({ ui: false, tag: 'span', className: 'xft-text', children: tn });
      const state = { anchor: tn, tn, icon: null, iconNode: null };
      const st = { value: '', icon: null, tone: null, size: null, weight: null, numeric: false, truncate: false, align: null, title: null, grow: false, className: '' };
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        uiIconText(state, { value: st.value, icon: st.icon });
        const cls = [st.className, 'xft-text'].concat(uiToneClasses(st, ['tone', 'size', 'weight', 'numeric', 'truncate', 'align', 'grow'])).filter(Boolean).join(' ');
        const title = st.title === null || st.title === undefined ? null : String(st.title);
        if (last && last.cls === cls && last.title === title) return;
        last = { cls, title };
        el.className = cls;
        if (title === null) el.removeAttribute('title'); else if (el.getAttribute('title') !== title) el.setAttribute('title', title);
      };
      el.ui(p);
      return el;
    }

    // ---- uiBadge: count / status chip; `corner` places it on a media frame ----
    // label, icon, tone, size, title, corner (center | start | end), className
    // (a legacy class a migrated badge keeps: xft-cell-badge; the cell rules
    // are scoped .xft-cell .xft-cell-badge so they win over the chip chrome)
    function uiBadge(props) {
      const p = props || {};
      const tn = document.createTextNode('');
      const el = uiEl({ ui: false, tag: 'span', className: 'xft-badge', children: tn });
      const state = { anchor: tn, tn, icon: null, iconNode: null };
      const st = { label: '', icon: null, tone: null, size: null, title: null, corner: null, className: '' };
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        uiIconText(state, { value: st.label, icon: st.icon });
        const cls = [st.className, 'xft-badge'].concat(uiToneClasses(st, ['tone', 'size', 'corner'])).filter(Boolean).join(' ');
        const title = st.title === null || st.title === undefined ? null : String(st.title);
        if (last && last.cls === cls && last.title === title) return;
        last = { cls, title };
        el.className = cls;
        if (title === null) el.removeAttribute('title'); else if (el.getAttribute('title') !== title) el.setAttribute('title', title);
      };
      el.ui(p);
      return el;
    }

    // ---- uiButton: THE button (header, tabs, icon-only, jump, send, copy...) ----
    // label, icon, trailingIcon, iconOnly, variant, size, title, disabled,
    // hidden, active, float, floatOffset, onClick, className (+ attrs / id at
    // creation). Structure is fixed: [icon] span(label) [trailing icon]; a
    // patch keeps every node and only writes what changed. iconOnly keeps the
    // label as .xft-sr text so textContent still equals the label (probes
    // find buttons by label).
    function uiButton(props) {
      const p = props || {};
      const st = {
        label: p.label === undefined ? '' : p.label,
        icon: p.icon || null,
        trailingIcon: p.trailingIcon || null,
        iconOnly: !!p.iconOnly,
        variant: p.variant || null,
        size: p.size || null,
        title: p.title === undefined ? null : p.title,
        disabled: !!p.disabled,
        hidden: !!p.hidden,
        active: !!p.active,
        float: p.float || null,
        floatOffset: p.floatOffset || 0,
        onClick: p.onClick || null,
        className: p.className === undefined ? 'xft-btn' : p.className
      };
      const tn = document.createTextNode(st.label);
      const span = uiEl({ tag: 'span', children: tn });
      const b = uiEl({ ui: false, tag: 'button', attrs: Object.assign({ type: 'button' }, p.attrs || {}) });
      const state = { anchor: span, tn, icon: null, iconNode: null, tail: null, tailIcon: null };
      b.appendChild(span);
      b.addEventListener('click', (e) => { if (st.onClick) st.onClick(e); });
      let last = null;
      b.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        // icon slots: reused when the name is unchanged, re-pathed in place otherwise
        uiIconText(state, { icon: st.icon });
        if (!st.trailingIcon && state.tail) { state.tail.remove(); state.tail = null; state.tailIcon = null; }
        if (st.trailingIcon && !state.tail) { state.tail = uiIcon(st.trailingIcon); b.appendChild(state.tail); state.tailIcon = st.trailingIcon; }
        else if (state.tail && st.trailingIcon !== state.tailIcon) { state.tail.ui({ name: st.trailingIcon }); state.tailIcon = st.trailingIcon; }
        // the label: one text node, written in place
        const label = st.label === null || st.label === undefined ? '' : String(st.label);
        if (tn.nodeValue !== label) tn.nodeValue = label;
        // class list: legacy classes + component classes, recomputed and
        // written only when different
        const cls = st.className ? st.className.split(/\s+/) : [];
        if (st.variant) cls.push('xft-v-' + st.variant);
        if (st.size) cls.push('xft-size-' + st.size);
        if (st.active) cls.push('xft-tab-active');
        if (st.iconOnly) cls.push('xft-btn-icon');
        if (st.float) cls.push('xft-float');
        const clsStr = cls.filter((c, i) => c && cls.indexOf(c) === i).join(' ');
        // tooltip: an explicit title wins; an icon-only button falls back to its label
        const title = st.title !== null && st.title !== undefined ? String(st.title) : (st.iconOnly ? label : null);
        const disabled = !!st.disabled, hidden = !!st.hidden;
        const spanCls = st.iconOnly ? 'xft-sr' : '';
        // float: one attribute + one custom property, read by the stylesheet
        if (st.float) {
          if (b.getAttribute('data-xft-float') !== st.float) b.setAttribute('data-xft-float', st.float);
          const off = (st.floatOffset || 0) + 'px';
          if (b.style.getPropertyValue('--xft-float-off') !== off) b.style.setProperty('--xft-float-off', off);
        } else if (b.hasAttribute('data-xft-float')) {
          b.removeAttribute('data-xft-float');
          b.style.removeProperty('--xft-float-off');
        }
        if (last && last.cls === clsStr && last.title === title && last.disabled === disabled && last.hidden === hidden && last.spanCls === spanCls) return;
        last = { cls: clsStr, title, disabled, hidden, spanCls };
        b.className = clsStr;
        if (span.className !== spanCls) span.className = spanCls;
        if (title === null) b.removeAttribute('title'); else if (b.getAttribute('title') !== title) b.setAttribute('title', title);
        b.disabled = disabled;
        b.hidden = hidden;
      };
      b.ui({});
      return b;
    }

    // ---- uiLayout: a flex row (default) or column ----
    // direction, align, gap (px), grow, scroll, className, children
    function uiLayout(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-layout', children: p.children });
      const st = { direction: 'row', align: null, gap: null, grow: false, scroll: false, className: '' };
      let last = null;
      el.ui = (patch) => {
        const q = patch || {};
        Object.assign(st, q);
        if ('children' in q) { el.replaceChildren(); uiAppend(el, q.children); }
        const cls = ['xft-layout', st.direction === 'column' ? 'xft-col' : '', st.align ? 'xft-align-' + st.align : '', st.grow ? 'xft-grow' : '', st.scroll ? 'xft-scroll' : '', st.className].filter(Boolean).join(' ');
        const gap = st.gap === null || st.gap === undefined ? '' : (typeof st.gap === 'number' ? st.gap + 'px' : String(st.gap));
        if (last && last.cls === cls && last.gap === gap) return;
        last = { cls, gap };
        el.className = cls;
        el.style.gap = gap;
      };
      el.ui(p);
      return el;
    }

    // ---- uiProgress: a track with one fill (bulk bar, per-job row bar) ----
    // value, max (the fill is value/max as a whole percent, clamped 0..100),
    // tone, className (the legacy class: xft-dlprog, xft-dlrowbar), fillTag
    // ('i' by default, 'b' for a row bar — the legacy CSS keys on the tag).
    // The fill width is the component's one inline style, written only when
    // the percent changes
    function uiProgress(props) {
      const p = props || {};
      const fill = uiEl({ tag: p.fillTag || 'i', className: 'xft-progress-fill' });
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-progress', children: fill });
      const st = { value: 0, max: 0, tone: null, className: '' };
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        const pct = st.max > 0 ? Math.min(100, Math.max(0, Math.floor((st.value / st.max) * 100))) : 0;
        const cls = ['xft-progress', st.tone ? 'xft-tone-' + st.tone : '', st.className].filter(Boolean).join(' ');
        if (last && last.cls === cls && last.pct === pct) return;
        last = { cls, pct };
        el.className = cls;
        fill.style.width = pct + '%';
      };
      el.ui(p);
      return el;
    }

    // ---- uiProgressRow: one download job row ----
    // label (the file name), title, value, max (the bar), percent (its text;
    // null = no number), icon (shown in place of the percent text: the x of
    // a failed row), meta (the right-hand text: speed), badge (a transient
    // status — retry 1/2, parts N, a failure reason — shown in place of meta
    // while set), tone (destructive = the legacy xft-dlrow-bad look).
    // Structure [name][bar][percent][meta], never rebuilt
    function uiProgressRow(props) {
      const p = props || {};
      const name = uiText({ className: 'xft-dlrowname' });
      const bar = uiProgress({ className: 'xft-dlrowbar', fillTag: 'b' });
      const pct = uiText({ className: 'xft-dlrowpct' });
      const meta = uiText({ className: 'xft-dlrowmeta' });
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-progress-row xft-dlrow', children: [name, bar, pct, meta] });
      const st = { label: '', title: null, value: 0, max: 0, percent: null, icon: null, meta: '', badge: null, tone: null };
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        name.ui({ value: st.label, title: st.title });
        bar.ui({ value: st.value, max: st.max, tone: st.tone });
        pct.ui({ value: st.percent === null || st.percent === undefined ? '' : String(st.percent), icon: st.icon });
        const note = st.badge === null || st.badge === undefined || st.badge === '' ? null : st.badge;
        meta.ui({ value: note === null ? (st.meta === null || st.meta === undefined ? '' : String(st.meta)) : String(note) });
        const cls = ['xft-progress-row', 'xft-dlrow', st.tone === 'destructive' ? 'xft-dlrow-bad' : ''].filter(Boolean).join(' ');
        if (el.className !== cls) el.className = cls;
      };
      el.ui(p);
      return el;
    }

    // ---- uiNote: the panel's notice bar. tone is info | warning | error;
    // hidden; children (a string is kept as ONE text node written in place —
    // the panel's note line; nodes / arrays replace the content)
    function uiNote(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-note', children: p.children });
      const st = { tone: null, hidden: false, children: p.children === undefined ? [] : p.children };
      let tn = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('children' in q) {
          if (typeof q.children === 'string') {
            if (!tn) { el.replaceChildren(); tn = document.createTextNode(''); el.appendChild(tn); }
            if (tn.nodeValue !== q.children) tn.nodeValue = q.children;
          } else { tn = null; el.replaceChildren(); uiAppend(el, q.children); }
        }
        const cls = ['xft-note', st.tone ? 'xft-tone-' + st.tone : ''].filter(Boolean).join(' ');
        if (el.className !== cls) el.className = cls;
        el.hidden = !!st.hidden;
      };
      el.ui(p);
      return el;
    }

    // ---- uiEmpty: an empty-state line. message; busy (a class flag while the
    // list is still loading — no extra node, the text is the indicator);
    // className (a second legacy class: xft-ai-empty)
    function uiEmpty(props) {
      const p = props || {};
      const msg = uiText({ value: p.message });
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-empty', children: msg });
      const st = { message: '', busy: false, className: '' };
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        msg.ui({ value: st.message });
        const cls = ['xft-empty', st.className, st.busy ? 'xft-busy' : ''].filter(Boolean).join(' ');
        if (el.className !== cls) el.className = cls;
      };
      el.ui(p);
      return el;
    }

    // ---- uiTextInput: the one-line input (search box, settings fields) ----
    // value, placeholder, type, size, grow, title, onInput, onChange. Typing
    // updates the stored value; a patch writes it only when it differs
    function uiTextInput(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'input', className: 'xft-input' });
      const st = { value: '', placeholder: null, type: 'text', size: null, grow: false, title: null, onInput: null, onChange: null };
      el.addEventListener('input', () => { st.value = el.value; if (st.onInput) st.onInput(); });
      el.addEventListener('change', () => { if (st.onChange) st.onChange(); });
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        const v = st.value === null || st.value === undefined ? '' : String(st.value);
        if (el.value !== v) el.value = v;
        const cls = ['xft-input', st.size ? 'xft-size-' + st.size : '', st.grow ? 'xft-grow' : ''].filter(Boolean).join(' ');
        const title = st.title === null || st.title === undefined ? null : String(st.title);
        const ph = st.placeholder === null || st.placeholder === undefined ? null : String(st.placeholder);
        if (last && last.cls === cls && last.title === title && last.ph === ph && last.type === st.type) return;
        last = { cls, title, ph, type: st.type };
        el.className = cls;
        if (el.type !== st.type) el.type = st.type;
        if (ph === null) el.removeAttribute('placeholder'); else if (el.getAttribute('placeholder') !== ph) el.setAttribute('placeholder', ph);
        if (title === null) el.removeAttribute('title'); else el.setAttribute('title', title);
      };
      el.ui(p);
      return el;
    }

    // ---- uiTextArea: the multi-line input (AI composer) ----
    // value, placeholder, rows, grow, onInput, onKeydown
    function uiTextArea(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'textarea', className: 'xft-ai-input' });
      const st = { value: '', placeholder: null, rows: null, grow: false, onInput: null, onKeydown: null };
      el.addEventListener('input', () => { st.value = el.value; if (st.onInput) st.onInput(); });
      el.addEventListener('keydown', (e) => { if (st.onKeydown) st.onKeydown(e); });
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        const v = st.value === null || st.value === undefined ? '' : String(st.value);
        if (el.value !== v) el.value = v;
        const cls = ['xft-ai-input', st.grow ? 'xft-grow' : ''].filter(Boolean).join(' ');
        const title = st.placeholder === null || st.placeholder === undefined ? null : String(st.placeholder);
        const rows = st.rows === null || st.rows === undefined ? null : String(st.rows);
        if (last && last.cls === cls && last.ph === title && last.rows === rows) return;
        last = { cls, ph: title, rows };
        el.className = cls;
        if (rows === null) el.removeAttribute('rows'); else if (el.getAttribute('rows') !== rows) el.setAttribute('rows', rows);
        if (title === null) el.removeAttribute('placeholder'); else if (el.getAttribute('placeholder') !== title) el.setAttribute('placeholder', title);
      };
      el.ui(p);
      return el;
    }

    // ---- uiCheckbox: a bare checkbox. The ROOT is the input (a tile must ----
    // not gain a wrapper); `label` is a title fallback, `className` carries
    // the legacy class (xft-selbox, xft-set-check). One shared change
    // listener: the per-element handler lives in a WeakMap, so a tile adds
    // no closure. checked, label, title, tabIndex, value, onChange, className
    const uiCheckboxHandlers = new WeakMap();
    function uicbChange(e) { const f = uiCheckboxHandlers.get(e.currentTarget); if (f) f(); }
    function uiCheckbox(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'input', attrs: { type: 'checkbox' } });
      const st = { checked: false, label: null, title: null, tabIndex: null, value: null, onChange: null, className: 'xft-check' };
      uiCheckboxHandlers.set(el, null);
      el.addEventListener('change', uicbChange);
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        if (el.checked !== !!st.checked) el.checked = !!st.checked;
        if (el.value !== (st.value === null || st.value === undefined ? '' : String(st.value))) el.value = st.value === null || st.value === undefined ? '' : String(st.value);
        uiCheckboxHandlers.set(el, st.onChange);
        const title = st.title !== null && st.title !== undefined ? String(st.title) : (st.label === null || st.label === undefined ? null : String(st.label));
        const ti = st.tabIndex === null || st.tabIndex === undefined ? null : String(st.tabIndex);
        if (last && last.cls === st.className && last.title === title && last.ti === ti) return;
        last = { cls: st.className, title, ti };
        el.className = st.className;
        if (title === null) el.removeAttribute('title'); else el.setAttribute('title', title);
        if (ti === null) el.removeAttribute('tabindex'); else el.setAttribute('tabindex', ti);
      };
      el.ui(p);
      return el;
    }

    // ---- uiField: a settings row = label text + control(s) [+ hint] ----
    // label, control (node or array), hint. The label span stays; a control
    // or hint patch swaps only that part
    function uiField(props) {
      const p = props || {};
      const lab = uiText({ value: p.label });
      const el = uiEl({ ui: false, tag: 'label', className: 'xft-set-row', children: [lab] });
      const st = { label: '', control: null, hint: null };
      let ctrls = [], hintEl = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('label' in q) lab.ui({ value: st.label });
        if ('control' in q) {
          for (const n of ctrls) n.remove();
          ctrls = (Array.isArray(st.control) ? st.control : [st.control]).filter(Boolean);
          const at = hintEl || null;
          for (const n of ctrls) el.insertBefore(n, at);
        }
        // the hint span is created once and patched in place (null removes it)
        if ('hint' in q) {
          if (st.hint === null || st.hint === undefined) { if (hintEl) { hintEl.remove(); hintEl = null; } }
          else if (!hintEl) { hintEl = uiText({ value: String(st.hint) }); el.appendChild(hintEl); }
          else hintEl.ui({ value: String(st.hint) });
        }
      };
      el.ui(p);
      return el;
    }

    // ---- uiCollapsible: the Advanced <details> of the settings form ----
    // label (the summary text), open, children (the body; a children patch
    // replaces the body's content, the summary node never moves)
    function uiCollapsible(props) {
      const p = props || {};
      const tn = document.createTextNode('');
      const body = uiEl({ tag: 'div', className: 'xft-set-group', children: p.children });
      const el = uiEl({ ui: false, tag: 'details', className: 'xft-set-adv', children: [uiEl({ tag: 'summary', children: tn }), body] });
      const st = { label: '', open: false, children: p.children === undefined ? [] : p.children };
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        const hadOpen = 'open' in q;
        Object.assign(st, q);
        if (tn.nodeValue !== st.label) tn.nodeValue = st.label === null || st.label === undefined ? '' : String(st.label);
        if ('children' in q) { body.replaceChildren(); uiAppend(body, q.children); }
        if (hadOpen && el.open !== !!st.open) el.open = !!st.open;
      };
      el.ui(p);
      return el;
    }

    // ---- uiTabs: the main tab row and the sub-tab row ----
    // items ([{ value, label, count }]), value, size, hidden, onChange,
    // className (row), itemClassName + variant (the legacy classes of a tab
    // button), children (trailing non-tab nodes: the count span, the right
    // cluster). An items patch updates each tab IN PLACE through ui() (its
    // label carries the live count, e.g. 'All 30'); a new value appends a
    // tab before the trailing children, a gone value removes it
    function uiTabs(props) {
      const p = props || {};
      const st = { items: [], value: null, size: null, hidden: false, onChange: null, className: 'xft-tabs', itemClassName: 'xft-btn xft-tab', variant: 'tab', children: [] };
      const el = uiEl({ ui: false, tag: 'div', className: st.className });
      const btns = new Map();
      let trailing = [];
      const itemLabel = (it) => it.count === undefined || it.count === null ? it.label : it.label + ' ' + it.count;
      const paintBtn = (b, it) => b.ui({ label: itemLabel(it), icon: it.icon || null, variant: st.variant, size: st.size, className: st.itemClassName, active: it.value === st.value });
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('items' in q) {
          const keep = new Set(st.items.map((it) => it.value));
          for (const [v, b] of btns) if (!keep.has(v)) { b.remove(); btns.delete(v); }
          let prev = null;
          for (const it of st.items) {
            let b = btns.get(it.value);
            if (!b) { b = uiButton({ onClick: () => { if (st.onChange) st.onChange(it.value); } }); btns.set(it.value, b); }
            paintBtn(b, it);
            // DOM order follows the items: a tab moves only when out of place
            if (prev ? b.previousSibling !== prev : el.firstChild !== b) el.insertBefore(b, prev ? prev.nextSibling : el.firstChild);
            prev = b;
          }
        } else if ('value' in q) {
          for (const [v, b] of btns) b.ui({ active: v === st.value });
        } else if ('size' in q || 'variant' in q || 'itemClassName' in q) {
          for (const it of st.items) { const b = btns.get(it.value); if (b) b.ui({ size: st.size, variant: st.variant, className: st.itemClassName }); }
        }
        if ('children' in q) { for (const n of trailing) n.remove(); trailing = []; uiAppend(el, q.children); trailing = [...el.childNodes].filter((n) => ![...btns.values()].includes(n)); }
        if (el.className !== st.className) el.className = st.className;
        if (el.hidden !== !!st.hidden) el.hidden = !!st.hidden;
      };
      el.ui(p);
      return el;
    }

    // ---- uiMenu: THE dropdown (no native <select> anywhere) ----
    // mode ('select': one value, the chosen item marked; 'filter': checkbox
    // list; 'action': buttons), label, prefix, value, options, items,
    // emptyText, active, hidden, title, className, grow, minWidth, onChange,
    // onSelect (minWidth: px floor for the wrapper, a layout-budget aid).
    // The root is a wrapper (xft-menu + the legacy class: xft-ordsel,
    // xft-gsel, xft-filter xft-selwrap) holding ONE uiButton (xft-menu-btn,
    // trailing chevron) and, while open, a .xft-fpop popup. The button shows
    // prefix + value in select mode ('Sort: Latest'), else `label`. ONE
    // shared document click listener closes the open menu from outside.
    // items: select options are [{ value, label }]; filter items are
    // [{ value, label, checked }] (a function is called at open time, so the
    // list reflects the current table); action items are [{ value, label }].
    let uiMenuOpen = null;
    let uiMenuDocListener = false;
    function ui_menuOutside(e) { if (uiMenuOpen && !uiMenuOpen.wrap.contains(e.target)) uiMenuOpen.close(); }
    function uiMenu(props) {
      const p = props || {};
      const st = { mode: 'select', label: '', prefix: '', value: null, options: [], items: [], emptyText: null, active: false, hidden: false, title: null, className: '', grow: false, minWidth: null, onChange: null, onSelect: null };
      const wrap = uiEl({ tag: 'div', className: 'xft-menu' });
      let pop = null;
      const m = { wrap, close: () => { if (pop) { pop.remove(); pop = null; } if (uiMenuOpen === m) uiMenuOpen = null; } };
      const btn = uiButton({ label: '', trailingIcon: 'chevron-down', className: 'xft-btn xft-menu-btn', onClick: () => { if (pop) { m.close(); return; } open(); } });
      wrap.appendChild(btn);
      const resolveItems = () => { const r = typeof st.items === 'function' ? st.items() : st.items; return Array.isArray(r) ? r : []; };
      // a native select was as wide as its WIDEST option (plus its arrow
      // box); a hidden sizer holding the widest label (xft-menu-alt, in the
      // wrapper's grid cell under the button) keeps that footprint with the
      // real font metrics, so the rows around it hold
      const altTn = document.createTextNode('');
      const alt = uiEl({ tag: 'span', className: 'xft-menu-alt', children: altTn });
      wrap.appendChild(alt);
      const fitWidth = () => {
        let wide = '';
        if (st.mode === 'select') for (const o of st.options) { const t = st.prefix + o.label; if (t.length > wide.length) wide = t; }
        if (altTn.nodeValue !== wide) altTn.nodeValue = wide;
      };
      const paint = () => {
        const opt = st.options.find((o) => o.value === st.value) || st.options[0] || null;
        let active = !!st.active;
        if (st.mode === 'filter') {
          // the active look = a subset is allowed (the old rule: not every value checked)
          const its = resolveItems();
          active = !!st.value && !(its.length > 0 && its.every((it) => st.value.has(it.value)));
        }
        btn.ui({ label: st.mode === 'select' ? st.prefix + (opt ? opt.label : '') : st.label, active, title: st.title });
        fitWidth();
        const cls = ['xft-menu', st.grow ? 'xft-grow' : '', st.className].filter(Boolean).join(' ');
        if (wrap.className !== cls) wrap.className = cls;
        const mw = st.minWidth ? st.minWidth + 'px' : '';
        if (wrap.style.minWidth !== mw) wrap.style.minWidth = mw;
        if (wrap.hidden !== !!st.hidden) wrap.hidden = !!st.hidden;
      };
      const open = () => {
        if (uiMenuOpen && uiMenuOpen !== m) uiMenuOpen.close();
        if (!uiMenuDocListener) { document.addEventListener('click', ui_menuOutside); uiMenuDocListener = true; }
        uiMenuOpen = m;
        pop = uiEl({ tag: 'div', className: 'xft-fpop' });
        if (st.mode === 'select') {
          for (const o of st.options) {
            pop.appendChild(uiButton({ label: o.label, icon: o.value === st.value ? 'check' : null, className: 'xft-btn xft-menu-item', onClick: () => { m.close(); st.value = o.value; paint(); if (st.onChange) st.onChange(o.value); } }));
          }
        } else if (st.mode === 'action') {
          const head = uiEl({ tag: 'div', className: 'xft-fpop-head' });
          for (const it of resolveItems()) head.appendChild(uiButton({ label: it.label, onClick: () => { m.close(); if (st.onSelect) st.onSelect(it.value); } }));
          pop.appendChild(head);
        } else {
          const its = resolveItems();
          // the boxes mirror the live selection (items carry `checked`); the
          // button's active look follows it
          const pre = its.filter((it) => it.checked !== undefined ? !!it.checked : !st.value || st.value.has(it.value));
          st.value = its.length && pre.length === its.length ? null : new Set(pre.map((it) => it.value));
          const head = uiEl({ tag: 'div', className: 'xft-fpop-head' });
          const boxes = () => [...pop.querySelectorAll('input[type=checkbox]')];
          const applyState = () => {
            const checked = new Set(boxes().filter((b) => b.checked).map((b) => b.value));
            st.value = checked.size === its.length ? null : checked;
            paint();
            if (st.onChange) st.onChange(st.value);
          };
          head.append(
            uiButton({ label: 'All', onClick: () => { for (const b of boxes()) b.ui({ checked: true }); applyState(); } }),
            uiButton({ label: 'None', onClick: () => { for (const b of boxes()) b.ui({ checked: false }); applyState(); } })
          );
          pop.appendChild(head);
          if (!its.length) { const none = uiEl({ tag: 'div', className: 'xft-empty', children: st.emptyText }); pop.appendChild(none); }
          for (const it of its) {
            pop.appendChild(uiEl({ tag: 'label', children: [
              uiCheckbox({ checked: it.checked !== undefined ? !!it.checked : !st.value || st.value.has(it.value), value: it.value, onChange: applyState }),
              uiEl({ tag: 'span', attrs: { title: it.value }, children: it.label })
            ] }));
          }
        }
        wrap.appendChild(pop);
        paint();
      };
      wrap.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        if (pop) m.close(); // a changed list / value: the next click rebuilds the popup
        paint();
      };
      wrap.ui(p);
      return wrap;
    }

    // ---- uiEdgeTab: the tab at the screen edge that opens the panel ----
    // icon, label, title, hidden, onClick (+ attrs at creation: id). Built
    // on uiButton with NO xft-btn class (its chrome is #xft-edge-btn); the
    // hidden prop toggles the legacy xft-edge-hidden class, not [hidden]
    function uiEdgeTab(props) {
      const p = props || {};
      const st = { icon: p.icon || null, label: p.label === undefined ? '' : p.label, title: p.title === undefined ? null : p.title, hidden: !!p.hidden, onClick: p.onClick || null, attrs: p.attrs || null };
      const b = uiButton({ label: st.label, icon: st.icon, iconOnly: true, title: st.title, className: '', attrs: st.attrs, onClick: st.onClick });
      const inner = b.ui;
      b.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        inner({ label: st.label, icon: st.icon, title: st.title, onClick: st.onClick });
        if (b.classList.contains('xft-edge-hidden') !== !!st.hidden) b.classList.toggle('xft-edge-hidden', !!st.hidden);
      };
      b.ui({});
      return b;
    }

    // ---- uiIconBox: a site favicon with a letter fallback (0.37.0) ----
    // src (the favicon href), fallback (the letter shown when the load
    // fails; none = the image is removed, as the link rows always did),
    // size (px), title, className (a legacy class: xft-lico). The ROOT is
    // the <img> (a link row keeps its image slot); on error the img is
    // replaced by a text node carrying the fallback, or removed
    function faviconSrcFor(url) {
      try { return new URL('/favicon.ico', String(url)).href; } catch (e) { return null; } // unparsable link: no icon at all
    }
    // the letter a failed favicon leaves behind: the host's first letter
    function hostLetterFor(url) {
      let host = '?';
      try { host = new URL(String(url)).hostname; } catch (e) {}
      return String(host).replace(/^www\./, '').charAt(0).toUpperCase();
    }
    function uiIconBox(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'img', className: p.className || 'xft-iconbox', attrs: { alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' } });
      const st = { src: null, fallback: null, size: null, title: null, className: p.className || 'xft-iconbox' };
      let tn = null; // the fallback text node, once the img was replaced
      el.addEventListener('error', () => {
        if (!st.fallback) { el.remove(); return; }
        if (tn) { tn.nodeValue = st.fallback; return; }
        tn = document.createTextNode(st.fallback);
        el.replaceWith(tn);
      });
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        // a new src brings the image back in place of a shown fallback
        if ('src' in q && tn && tn.parentNode) { tn.replaceWith(el); tn = null; }
        if ('src' in q) { if (st.src === null) el.removeAttribute('src'); else el.setAttribute('src', st.src); }
        if ('fallback' in q && tn) { if (st.fallback) tn.nodeValue = st.fallback; else { tn.remove(); tn = null; } }
        if ('size' in q) { if (st.size === null) { el.removeAttribute('width'); el.removeAttribute('height'); } else { el.setAttribute('width', st.size); el.setAttribute('height', st.size); } }
        if ('title' in q) { if (st.title === null || st.title === undefined) el.removeAttribute('title'); else el.setAttribute('title', String(st.title)); }
        if ('className' in q && el.className !== st.className) el.className = st.className;
      };
      el.ui(p);
      return el;
    }

    // ---- uiMediaFrame: a media frame with ONE state (0.37.0) ----
    // state (loading | ok | stalled | broken | null), fit, className (the
    // legacy class the stylesheet keys on: xft-cell, xft-vslot, xft-vthumb,
    // xft-embed-host), attrs (at creation: data-xft-url, title), children.
    // The state classes stay on the frame itself. The stalled / broken
    // caption is a real uiText in an overlay (.xft-frame-note, styled for
    // every frame host: xft-cell, xft-vslot, xft-vthumb, xft-embed-host)
    // that is CREATED on entering those states and REMOVED on leaving them,
    // so a healthy tile keeps exactly its child nodes (R15). Only the
    // frame's own classes are touched: xft-sel / xft-out / xft-album on a
    // tile belong to the grid.
    const UI_FRAME_CLASS = { loading: 'xft-loading', stalled: 'xft-stalled', broken: 'xft-broken' };
    const UI_FRAME_NOTE = { stalled: 'retrying', broken: 'broken link' };
    function uiMediaFrame(props) {
      const p = props || {};
      const st = { state: null, className: p.className || '' };
      const el = uiEl({ ui: false, tag: 'div', className: ((p.className || '') + ' xft-frame').trim(), attrs: p.attrs || {}, children: p.children });
      let note = null;
      const paintState = () => {
        const s = UI_FRAME_CLASS[st.state] ? st.state : null;
        for (const k of ['loading', 'stalled', 'broken']) el.classList.toggle(UI_FRAME_CLASS[k], k === s);
        const want = s ? UI_FRAME_NOTE[s] : null;
        if (want && !note) { note = uiEl({ tag: 'div', className: 'xft-frame-note', children: uiText({ value: want }) }); el.appendChild(note); }
        else if (want && note && note.firstChild.ui().value !== want) note.firstChild.ui({ value: want }); // stalled -> broken: same node, new caption
        else if (!want && note) { note.remove(); note = null; }
        st.state = s;
      };
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('children' in q) { el.replaceChildren(); uiAppend(el, q.children); }
        if ('className' in q) el.className = ((st.className || '') + ' xft-frame').trim();
        // box: the frame's own pixel size (the viewer image slot is sized to the image's aspect)
        if ('box' in q) {
          const bx = q.box;
          if (!bx) { el.style.removeProperty('width'); el.style.removeProperty('height'); }
          else { el.style.width = bx.w + 'px'; el.style.height = bx.h + 'px'; }
        }
        if ('state' in q || 'className' in q) paintState();
      };
      el.ui(p);
      return el;
    }

    // ---- uiMedia: the media element of a tile, the viewer or a filmstrip ----
    // thumb (0.37.0; was buildMediaEl in rt-media.js). kind (image | video |
    // embed), url, thumb (true = the capped thumb-cache lane a cell uses),
    // poster, pageUrl (the landing page of an embedded image). The ROOT is
    // the <img> / <video> / tile div / embed host itself, so the loading
    // code below (src ladders, poster swapping, hover swap, the stall and
    // broken writes) is unchanged in effect; only element creation moved
    // here. A patch writes url (the src of an img / video) and poster (a
    // video's poster attribute); kind / thumb / pageUrl are creation-only.
    function uiMedia(props) {
      const p = props || {};
      const kind = p.kind, url = p.url, thumb = !!p.thumb, pageUrl = p.pageUrl || '', poster = p.poster || '';
      const st = { kind: kind, url: url, thumb: thumb, poster: poster || null, pageUrl: pageUrl };
      if (kind === 'embed') {
        // Embed thumbs: base no-fetch tile (hosts rate-limit, some embeds
        // autostart); the poster — parsed from the embed page's og:image —
        // fills it in async when it arrives. The viewer mounts the live
        // iframe on click.
        if (thumb) {
          const tile = uiEl({ tag: 'div', className: 'xft-vtile' });
          // deferred a tick: the cached path resolves synchronously, before
          // renderRange has inserted the row into the document
          ensureEmbedPoster(url, (pp) => setTimeout(() => attachTilePoster(tile, pp), 0));
          return tile; // a plain uiEl: keep its own ui
        }
        // native <video> first: hosts exposing a sign endpoint serve the
        // raw mp4 — no third-party player UI. Any failure (no endpoint,
        // sign error, stream error) falls back to the embed iframe.
        const host = uiMediaFrame({ className: 'xft-embed-host', state: 'loading' });
        let mode = 'none';
        const mountIframe = () => {
          if (mode === 'iframe') return;
          mode = 'iframe';
          const f = uiEl({ tag: 'iframe', attrs: { src: url, allow: 'fullscreen', allowfullscreen: true } });
          f.addEventListener('error', () => { host.ui({ state: 'broken' }); markMediaBroken(f); });
          host.ui({ children: [f], state: 'ok' });
        };
        const mountVideo = (src) => {
          if (mode !== 'none' || !src) return;
          mode = 'video';
          const v = uiEl({ tag: 'video', attrs: { controls: true, autoplay: true } });
          // the CDN rejects foreign Referers — media requests must go out
          // with none, or playback 403s
          v.referrerPolicy = 'no-referrer';
          armVideoAutoplay(v);
          v.src = src;
          v.addEventListener('error', () => { mode = 'none'; mountIframe(); }, { once: true });
          v.addEventListener('loadeddata', () => markMediaLoaded(v), { once: true });
          host.ui({ children: [v], state: 'ok' });
        };
        resolveEmbedStream(url, (src) => { if (src) mountVideo(src); else mountIframe(); });
        // the host IS a uiMediaFrame: keep its own ui (children + state). Wrapping
        // it in mediaWire would replace that method and mount nothing.
        return host;
      }
      if (kind === 'video') {
        if (thumb) {
          // Video thumbs: a styled tile + the cell's play badge is instant and
          // safe (media hosts rate-limit; a video-heavy thread = hundreds of
          // queued metadata requests stuck LOADING). PAGE-BACKED videos get
          // one landing-page GET through the shared poster queue — its
          // og:image is the preview (bunkr /f/ pages, filester /d/ pages,
          // moved-CDN directs). Same-host files never hit this.
          const tile = uiEl({ tag: 'div', className: 'xft-vtile' });
          if (poster) {
            // unfurl-card poster captured at extraction (video-file hosts
            // with no og:image) — no per-video page fetch needed
            attachTilePoster(tile, poster);
          } else if (isVideoPageUrl(url) || (VID_EXT_RE.test(url) && extractDomain(url) !== hostKey(location.host))) {
            ensureEmbedPoster(url, (pp) => setTimeout(() => attachTilePoster(tile, pp), 0));
          }
          return tile; // a plain uiEl: keep its own ui
        }
        const v = uiEl({ tag: 'video', attrs: { controls: true, autoplay: true } });
        if (poster) v.setAttribute('poster', poster);
        armVideoAutoplay(v);
        // file-PAGE urls (host /v/ or /f/ pages carrying the media behind a
        // sign endpoint or page parse) resolve to the direct src first; the
        // raw page URL is never playable as bytes. Resolution failure falls
        // back to the raw URL — same broken-tile behavior as before.
        if (isVideoPageUrl(url)) {
          resolveEmbedStream(url, (src) => {
            if (!src) { v.src = url; return; }
            // resolved CDNs reject foreign Referers — request with none
            v.referrerPolicy = 'no-referrer';
            v.src = src;
          });
        } else {
          v.src = url;
        }
        v.addEventListener('error', function onErr() {
          // a direct CDN file that 301'd to an HTML page (bunkr cdn -> /f/)
          // errors on first load — resolve through the page carrier once,
          // then give up as broken. xftMoved doubles as the PENDING flag: the
          // resolve walk (fetch + sign) can outlast the dead-probe below,
          // which must not retire a slot that is about to play.
          if (!v.dataset.xftMoved) {
            v.dataset.xftMoved = '1';
            resolveEmbedStream(url, (src) => {
              v.dataset.xftMoved = '';
              if (src) {
                // undo any dead-probe misfire, then swap — load clears the rest
                brokenMediaUrls.delete(url);
                const host = v.closest('.xft-cell, .xft-vslot');
                if (host && host.ui) host.ui({ state: 'ok' });
                v.referrerPolicy = 'no-referrer';
                v.src = src;
                return;
              }
              markMediaBroken(v, url);
            });
            return;
          }
          markMediaBroken(v, url);
        });
        v.addEventListener('loadeddata', () => markMediaLoaded(v), { once: true });
        // cached failures never fire events — probe after a moment; NEVER
        // while a moved-page resolve is pending (the real-host walk takes
        // longer than this timer)
        setTimeout(() => {
          if (v.readyState === 0 && v.networkState === 3 && !v.dataset.xftMoved) markMediaBroken(v, url); // NETWORK_NO_SOURCE
        }, 800);
        return mediaWire(v, st);
      }
      // ---------- CELLS (thumb=true): cached capped thumbs only ----------
      // One fetch per URL through the byte cache, decode bounded at
      // THUMB_MAX_SIDE, instant re-entry after pool eviction (memory layer
      // hit fires synchronously — src set before the element is even
      // attached, no shimmer flash). The legacy direct-URL path below runs
      // ONLY as the failure fallback: a URL the thumb fetch cannot serve
      // keeps today's error policy (HQ chain, moved-page resolve, stall,
      // video retry) minus the in-cell landing-page HQ swap — cells never
      // pull full-res originals anymore; the viewer and downloads do.
      if (thumb) {
        const im = uiEl({ tag: 'img', attrs: { alt: '', loading: 'lazy', decoding: 'async' } });
        let still = null;            // the cached still's objectURL (hover restores it)
        let settled = false;         // thumb lane finished (either way)
        const wireFallback = () => {
          if (settled) return;
          settled = true;
          const cands = hqCandidates(url);
          let ci = Math.min(hqStage.get(url) || 0, cands.length - 1);
          const isHqStage = (i) => cands.length > 1 && i < cands.length - 1;
          const setStage = (i) => {
            ci = i;
            hqStage.set(url, i);
            im.src = cands[i];
          };
          im.addEventListener('error', function onErr() {
            noteOriginResult(cands[ci], false);
            if (isHqStage(ci)) {
              if (ci === 0 && !hqTriedRetry.has(url) && originBursting(cands[ci])) {
                hqTriedRetry.add(url);
                im.removeAttribute('src');
                setTimeout(() => { if (ci === 0) setStage(0); }, 1500);
                return;
              }
              setStage(ci + 1);
              return;
            }
            im.removeEventListener('error', onErr);
            if (!im.dataset.xftMoved) {
              im.dataset.xftMoved = '1';
              resolveEmbedStream(url, (src) => {
                im.dataset.xftMoved = '';
                if (src) {
                  brokenMediaUrls.delete(url);
                  const host = im.closest('.xft-cell, .xft-vslot, .xft-vthumb');
                  if (host && host.ui) host.ui({ state: 'ok' });
                  im.referrerPolicy = 'no-referrer';
                  im.src = src;
                  return;
                }
                markMediaBroken(im, url);
              });
              return;
            }
            if (originBursting(url)) { enterStall(im, url); return; }
            const v = uiEl({ tag: 'video', attrs: { preload: 'metadata', muted: true } });
            v.src = url;
            v.addEventListener('error', () => markMediaBroken(v, url));
            v.addEventListener('loadedmetadata', () => { if (im.parentNode) im.replaceWith(v); markMediaLoaded(v); });
            v.load();
            setTimeout(() => { if (v.readyState === 0) markMediaBroken(v, url); }, 6000);
          });
          setStage(ci);
          const checkDead = () => { if (!im.dataset.xftMoved && im.getAttribute('src') && im.complete && im.naturalWidth <= 1 && !stallState.has(url)) markMediaBroken(im, url); };
          if (im.getAttribute('src') && im.complete) { checkDead(); checkTinyMedia(im, url); if (im.naturalWidth > 1) markMediaLoaded(im); }
          else {
            im.addEventListener('load', () => { checkDead(); checkTinyMedia(im, url); markMediaLoaded(im); });
            setTimeout(() => { checkDead(); checkTinyMedia(im, url); }, 800);
          }
        };
        const applyStill = (u, sync) => {
          if (settled || !u) return;
          settled = true;
          still = u;
          im.src = u;
          // reveal gate: sync hits pass it pre-attach (nothing painted yet);
          // async arrivals pass it on load, after decode
          if (sync) im.classList.add('xft-ok');
          im.addEventListener('load', () => { im.classList.add('xft-ok'); checkTinyMedia(im, url); markMediaLoaded(im); }, { once: true });
        };
        const hit = thumbFor(url, (u) => { if (u) applyStill(u, false); else wireFallback(); }, im);
        if (hit) applyStill(hit, true);
        // animated gifs: the cell holds the still frame; hover swaps in the
        // original bytes (memory LRU), leaving restores the still
        if (isGifUrl(url) || thumbIsGif(url)) {
          const play = () => {
            const u = gifOriginalUrl(url, (u2) => { if (u2 && im.matches(':hover') && still) im.src = u2; });
            if (u && still) im.src = u;
          };
          const stop = () => { if (still && im.src !== still) im.src = still; };
          im.addEventListener('pointerenter', play);
          im.addEventListener('pointerleave', stop);
        }
        return mediaWire(im, st);
      }
      // ---------- VIEWER / filmstrip (thumb=false): full-res, unchanged ----------
      const im = uiEl({ tag: 'img', attrs: { alt: '', loading: 'lazy', decoding: 'async' } });
      const cands = hqCandidates(url);
      let ci = Math.min(hqStage.get(url) || 0, cands.length - 1);
      const setStage = (i) => {
        ci = i;
        hqStage.set(url, i);
        im.src = cands[i];
      };
      im.addEventListener('error', function onErr() {
        noteOriginResult(cands[ci], false);
        if (cands.length > 1 && ci < cands.length - 1) { setStage(ci + 1); return; }
        im.removeEventListener('error', onErr);
        if (!im.dataset.xftMoved) {
          im.dataset.xftMoved = '1';
          resolveEmbedStream(url, (src) => {
            im.dataset.xftMoved = '';
            if (src) {
              brokenMediaUrls.delete(url);
              const host = im.closest('.xft-cell, .xft-vslot, .xft-vthumb');
              if (host && host.ui) host.ui({ state: 'ok' });
              im.referrerPolicy = 'no-referrer';
              im.src = src;
              return;
            }
            markMediaBroken(im, url);
          });
          return;
        }
        markMediaBroken(im, url);
      });
      setStage(ci);
      if (pageUrl && cands.length === 1) {
        let retriedHq = false;
        const wantHq = (force2) => resolveImagePage(pageUrl, url, (full) => {
          if (!full) {
            if (!retriedHq && im.isConnected) { retriedHq = true; setTimeout(() => wantHq(true), 31000); }
            return;
          }
          if (im.src === full) return;
          loadSwapImg(full, (top, noRef) => {
            const host = im.parentNode;
            const src2 = top.src;
            if (!host || im.src === src2) return;
            top.alt = '';
            top.className = 'xft-hq-top xft-ok';
            if (noRef) im.referrerPolicy = 'no-referrer';
            host.appendChild(top);
            requestAnimationFrame(() => top.classList.add('xft-hq-on'));
            setTimeout(() => { im.src = src2; top.remove(); }, 450);
          }, () => {});
        }, force2 || !thumb);
        wantHq();
      }
      const checkDeadV = () => { if (!im.dataset.xftMoved && im.getAttribute('src') && im.complete && im.naturalWidth <= 1 && !stallState.has(url)) markMediaBroken(im, url); };
      if (im.getAttribute('src') && im.complete) { checkDeadV(); checkTinyMedia(im, url); if (im.naturalWidth > 1) markMediaLoaded(im); }
      else {
        im.addEventListener('load', () => { checkDeadV(); checkTinyMedia(im, url); markMediaLoaded(im); });
        setTimeout(() => { checkDeadV(); checkTinyMedia(im, url); }, 800);
      }
      return mediaWire(im, st);
    }
    // the media element's ui(): url / poster are live writes on an img or
    // video; the rest is a read
    function mediaWire(el, st) {
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('url' in q && (el.tagName === 'IMG' || el.tagName === 'VIDEO')) { if (st.url === null) el.removeAttribute('src'); else el.src = st.url; }
        if ('poster' in q && el.tagName === 'VIDEO') { if (!st.poster) el.removeAttribute('poster'); else el.setAttribute('poster', st.poster); }
        // fill: the element fills its frame box completely (a small image is
        // upscaled to the viewer slot instead of leaving a black border)
        if ('fill' in q && el.tagName === 'IMG') { el.style.width = '100%'; el.style.height = '100%'; el.style.objectFit = 'contain'; }
      };
      return el;
    }

    // ---- uiGroupHeader: a grid group or album header (0.37.0) ----
    // icon (the album URL the favicon comes from), label, href (the album
    // page: the label becomes a link), title (the jump tooltip), count,
    // action (a node: the per-album download button), sub (the sub-header
    // look), onJump (click handler; its presence is the xft-gjump cursor).
    // Structure [icon][label][count] line [action], each part present only
    // when given, never rebuilt on a patch
    function uiGroupHeader(props) {
      const p = props || {};
      const st = { icon: null, label: '', href: null, title: null, count: null, action: null, sub: false, onJump: null };
      const line = uiEl({ tag: 'span', className: 'xft-gline' });
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-ghead xft-grouphead', children: line });
      let iconBox = null, labelEl = null, labelTn = null, countEl = null, countTn = null, actionEl = null;
      el.addEventListener('click', (e) => { if (st.onJump) st.onJump(e); });
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('icon' in q) {
          if (st.icon && !iconBox) { iconBox = uiEl({ tag: 'span', className: 'xft-gicon' }); el.insertBefore(iconBox, el.firstChild); }
          if (iconBox) {
            iconBox.replaceChildren();
            if (st.icon) {
              const src = faviconSrcFor(st.icon);
              iconBox.appendChild(src ? uiIconBox({ src: src, size: 16, fallback: hostLetterFor(st.icon) }) : document.createTextNode(hostLetterFor(st.icon)));
            } else { iconBox.remove(); iconBox = null; }
          }
        }
        if (!labelEl) {
          labelEl = st.href ? uiEl({ tag: 'a', attrs: { target: '_blank', rel: 'noopener noreferrer', title: 'Open the album page' } }) : uiEl({ tag: 'span' });
          labelTn = document.createTextNode('');
          labelEl.appendChild(labelTn);
          el.insertBefore(labelEl, line);
        }
        const label = st.label === null || st.label === undefined ? '' : String(st.label);
        if (labelTn.nodeValue !== label) labelTn.nodeValue = label;
        const lcls = 'xft-glabel';
        if (labelEl.className !== lcls) labelEl.className = lcls;
        if ('href' in q && labelEl.tagName === 'A') { if (st.href) labelEl.setAttribute('href', st.href); else labelEl.removeAttribute('href'); }
        if ('count' in q) {
          if (st.count === null || st.count === undefined || st.count === '') { if (countEl) { countEl.remove(); countEl = null; countTn = null; } }
          else if (!countEl) { countTn = document.createTextNode(''); countEl = uiEl({ tag: 'span', className: 'xft-gcount', children: countTn }); el.insertBefore(countEl, line); }
          if (countEl) { const c = String(st.count); if (countTn.nodeValue !== c) countTn.nodeValue = c; }
        }
        if ('action' in q) { if (actionEl) actionEl.remove(); actionEl = st.action || null; if (actionEl) el.appendChild(actionEl); }
        const cls = ['xft-ghead', st.sub ? 'xft-gsub' : '', st.href ? 'xft-galbum' : '', st.onJump ? 'xft-gjump' : ''].filter(Boolean).join(' ');
        if (el.className !== cls) el.className = cls;
        if (st.title === null || st.title === undefined) el.removeAttribute('title'); else if (el.getAttribute('title') !== String(st.title)) el.setAttribute('title', String(st.title));
      };
      el.ui(p);
      return el;
    }

    // ---- uiLinkRow: one Links-tab row (0.37.0) ----
    // icon (the favicon href of the link; null = none), href, label (the
    // link text), note (the first-column post label: a string, or a node the
    // caller wired — its presence is the xft-lrow-first look), title (the
    // anchor's tooltip), onCopy (the Copy button's click handler; the event's
    // currentTarget is the button). Structure [note] [favicon] a [Copy]
    function uiLinkRow(props) {
      const p = props || {};
      const st = { icon: null, href: null, label: '', note: null, spacer: false, title: null, onCopy: null };
      const tn = document.createTextNode('');
      const link = uiEl({ tag: 'a', attrs: { target: '_blank', rel: 'noopener noreferrer' }, children: tn });
      const copy = uiButton({ label: 'Copy', className: 'xft-btn xft-lcopy', onClick: (e) => { if (st.onCopy) st.onCopy(e); } });
      const cell = uiEl({ tag: 'div', className: 'xft-lcell-link', children: [link, copy] });
      const row = uiEl({ ui: false, tag: 'div', className: 'xft-lrow xft-linkrow', children: cell });
      let favicon = null, noteEl = null, noteTn = null, spacerEl = null;
      row.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('icon' in q) {
          if (!st.icon) { if (favicon) { favicon.remove(); favicon = null; } }
          else if (!favicon) { favicon = uiIconBox({ src: st.icon, size: 14, className: 'xft-lico xft-iconbox' }); cell.insertBefore(favicon, link); }
          else favicon.ui({ src: st.icon });
        }
        if ('href' in q) { if (st.href) link.setAttribute('href', st.href); else link.removeAttribute('href'); }
        const label = st.label === null || st.label === undefined ? '' : String(st.label);
        if (tn.nodeValue !== label) tn.nodeValue = label;
        if ('title' in q) { if (st.title === null || st.title === undefined) link.removeAttribute('title'); else link.setAttribute('title', String(st.title)); }
        if ('note' in q) {
          // a string note is written into the existing label cell; a node
          // note (or null) replaces whatever was there
          if (noteTn && typeof st.note === 'string') { if (noteTn.nodeValue !== st.note) noteTn.nodeValue = st.note; }
          else {
            if (noteEl) { noteEl.remove(); noteEl = null; noteTn = null; }
            if (st.note !== null && st.note !== undefined && st.note !== '') {
              if (typeof st.note === 'string') { noteTn = document.createTextNode(st.note); noteEl = uiEl({ tag: 'div', className: 'xft-lcell-label', children: noteTn }); }
              else noteEl = st.note;
              row.insertBefore(noteEl, cell);
            }
          }
        }
        // spacer: an empty first cell (a row that is not its post's first keeps
        // the grid's label column without getting the first-row padding)
        if (st.spacer && !spacerEl && !noteEl) { spacerEl = uiEl({ tag: 'div' }); row.insertBefore(spacerEl, cell); }
        else if (!st.spacer && spacerEl) { spacerEl.remove(); spacerEl = null; }
        const cls = ['xft-lrow', noteEl ? 'xft-lrow-first' : ''].filter(Boolean).join(' ');
        if (row.className !== cls) row.className = cls;
      };
      row.ui(p);
      return row;
    }

    // ---- uiTable: a host-styled table (0.37.0; the replies widget) ----
    // columns (head labels), rows (arrays of cells: strings become spans,
    // nodes are appended as they are), emptyText (shown instead of the head
    // when there are no rows), host (no colours of its own: the forum's
    // text colour is inherited). A rows patch rebuilds the body rows only;
    // the head stays
    function uiTable(props) {
      const p = props || {};
      const st = { columns: [], rows: [], emptyText: null, host: false };
      const el = uiEl({ tag: 'div', className: 'xft-rtable xft-table' });
      let head = null, body = [];
      const render = () => {
        for (const n of body) n.remove();
        body = [];
        if (head) { head.remove(); head = null; }
        if (!st.rows.length && st.emptyText) { head = uiText({ value: st.emptyText, className: 'xft-table-empty', grow: true }); el.appendChild(head); return; }
        head = uiEl({ tag: 'div', className: 'xft-rrow xft-rhead xft-thead', children: st.columns.map((c) => uiEl({ tag: 'span', className: 'xft-tcell', children: c === null || c === undefined ? '' : String(c) })) });
        el.appendChild(head);
        for (const r of st.rows) {
          const cells = (Array.isArray(r) ? r : [r]).map((c) => (typeof c === 'string' || typeof c === 'number') ? uiEl({ tag: 'span', className: 'xft-tcell', children: String(c) }) : c).filter(Boolean);
          const row = uiEl({ tag: 'div', className: 'xft-rrow xft-trow', children: cells });
          el.appendChild(row);
          body.push(row);
        }
      };
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('columns' in q || 'rows' in q || 'emptyText' in q) render();
        const cls = ['xft-rtable', 'xft-table', st.host ? 'xft-table-host' : ''].filter(Boolean).join(' ');
        if (el.className !== cls) el.className = cls;
      };
      el.ui(p);
      return el;
    }
    // text + http(s) links only (a reply snippet) — model output-style
    // discipline: raw text never touches innerHTML, link hrefs locked to
    // http(s) at parse time. Was appendLinkedText in rt-replies.js
    function appendLinkedText(el, text) {
      const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
      const s = String(text || '');
      let last = 0, m;
      while ((m = URL_RE.exec(s))) {
        if (m.index > last) el.appendChild(document.createTextNode(s.slice(last, m.index)));
        el.appendChild(uiEl({ tag: 'a', attrs: { href: m[1], target: '_blank', rel: 'noopener noreferrer' }, children: m[1] }));
        last = m.index + m[1].length;
      }
      if (last < s.length) el.appendChild(document.createTextNode(s.slice(last)));
    }

    // ---- uiSurface: a panel, the viewer, the settings drawer (0.38.0) ----
    // kind (panel | viewer | settings — fixed at creation: panel writes
    // #xft-panel.xft-panel, viewer #xft-viewer, settings .xft-settings),
    // open (true = show; false = the close animation then hide / remove;
    // 'instant' = hide / remove at once, the navigation swap and the Save),
    // onClose (called when a close finished), children (a replacement
    // patch). The component owns the animation classes: xft-open on the
    // panel (a slide, no removal), xft-vwin / xft-vclose on the viewer and
    // the settings drawer, and the timed removal on close (160ms). A close
    // that is interrupted by an open cancels the timer.
    const UI_SURFACE = { panel: { id: 'xft-panel', className: 'xft-panel' }, viewer: { id: 'xft-viewer', className: '' }, settings: { id: null, className: 'xft-settings' } };
    function uiSurface(props) {
      const p = props || {};
      const k = UI_SURFACE[p.kind] ? p.kind : 'panel';
      const st = { kind: k, open: false, fit: false, onClose: null, children: p.children === undefined ? [] : p.children };
      const el = uiEl({ ui: false, tag: 'div', className: k === 'settings' ? 'xft-settings' : (k === 'viewer' ? '' : 'xft-panel'), attrs: UI_SURFACE[k].id ? { id: UI_SURFACE[k].id } : {}, children: p.children });
      let timer = null;
      const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
      const closeNow = () => { if (k === 'viewer') el.remove(); else el.hidden = true; if (st.onClose) st.onClose(); };
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        const was = st.open; // the state before this patch (a close only acts on an open surface)
        Object.assign(st, q);
        if ('children' in q) { el.replaceChildren(); uiAppend(el, q.children); }
        // fit: the viewer's 1:1 toggle (xft-vfit on the viewer; the CSS keys on it)
        if ('fit' in q) el.classList.toggle('xft-vfit', !!st.fit);
        if ('open' in q) {
          if (k === 'panel') el.classList.toggle('xft-open', q.open === true);
          else if (q.open === false && was === false) { /* never opened: nothing to close */ }
          else {
            clearTimer(); // a close interrupted by an open (or Save) cancels the timer
            if (q.open === true) {
              el.classList.remove('xft-vclose');
              el.hidden = false;
              requestAnimationFrame(() => { if (st.open === true) el.classList.add('xft-vwin'); });
            } else if (q.open === 'instant') { el.classList.remove('xft-vwin'); closeNow(); }
            else {
              el.classList.remove('xft-vwin');
              el.classList.add('xft-vclose');
              timer = setTimeout(() => { timer = null; el.classList.remove('xft-vclose'); closeNow(); }, 160);
            }
          }
        }
      };
      el.ui(p);
      // the drawer starts closed (hidden); the panel and the viewer never
      // carry [hidden]
      if (k === 'settings') el.hidden = true;
      return el;
    }

    // ---- uiMessage: one AI chat bubble (0.38.0) ----
    // role (user | assistant | note | error | pending: the legacy class
    // pair on one node), children (a string is ONE text node written in
    // place — a user line, a note, an error; nodes / arrays replace the
    // content — an assistant reply is uiRichText output), caret (opt-in for
    // a pending string stream: keeps one stable uiCaret after the text node).
    // A pending bubble with node content ends in a uiCaret (created once,
    // kept across patches); the bare '…' placeholder has none.
    const UI_MESSAGE_ROLE = { user: 'xft-ai-user', assistant: 'xft-ai-asst', note: 'xft-ai-note', error: 'xft-ai-err', pending: 'xft-ai-asst xft-ai-pend' };
    function uiMessage(props) {
      const p = props || {};
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-ai-m', children: p.children });
      const st = { role: p.role || 'user', children: p.children === undefined ? [] : p.children, caret: !!p.caret };
      let tn = null, caret = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('children' in q) {
          if (typeof q.children === 'string') {
            if (!tn) {
              if (caret) { caret.remove(); caret = null; }
              el.replaceChildren(); tn = document.createTextNode(''); el.appendChild(tn);
            }
            if (tn.nodeValue !== q.children) tn.nodeValue = q.children;
          } else {
            if (caret) { caret.remove(); caret = null; }
            tn = null; el.replaceChildren(); uiAppend(el, q.children);
          }
        }
        const cls = 'xft-ai-m ' + (UI_MESSAGE_ROLE[st.role] || UI_MESSAGE_ROLE.user);
        if (el.className !== cls) el.className = cls;
        // the caret: a pending bubble with node content ends in one; a
        // string stream opts in via caret:true (never on the '…' placeholder)
        const wantCaret = st.role === 'pending' && (
          tn === null ? el.childNodes.length > 0 : !!st.caret && !!tn.nodeValue && tn.nodeValue !== '…'
        );
        if (wantCaret && !caret) { caret = uiCaret(); el.appendChild(caret); }
        else if (!wantCaret && caret) { caret.remove(); caret = null; }
      };
      el.ui(p);
      return el;
    }

    // ---- uiCaret: the streaming caret at the end of a pending bubble ----
    function uiCaret() {
      const el = uiEl({ ui: false, tag: 'span', className: 'xft-ai-caret' });
      const st = {};
      el.ui = (patch) => st; // no props: ui() is a read
      return el;
    }

    // ---- uiRichText: the markdown renderer (0.38.0; was mdRenderInto in ----
    // rt-aitab.js). uiRichText(target, blocks) clears `target` and writes
    // the blocks (pure mdParse tokens) into it through uiEl — elements and
    // text nodes only, never innerHTML. Without a target it returns a fresh
    // DocumentFragment holding the nodes (a uiMessage children value). The
    // tag set is fixed: hr, pre, code, h2-h4, blockquote, ul, ol, li, p,
    // strong, em, a, br
    function mdInlineInto(el, segs) {
      for (const s of segs) {
        if (s.c === 'code') el.appendChild(uiEl({ tag: 'code', className: 'xft-ai-icode', children: s.s }));
        else if (s.c === 'strong') el.appendChild(uiEl({ tag: 'strong', children: s.s }));
        else if (s.c === 'em') el.appendChild(uiEl({ tag: 'em', children: s.s }));
        else if (s.c === 'link') el.appendChild(uiEl({ tag: 'a', attrs: { href: s.href, target: '_blank', rel: 'noopener noreferrer' }, children: s.s })); // http(s) only, enforced at token level
        else {
          const parts = String(s.s).split('\n'); // soft newlines -> <br>
          for (let k2 = 0; k2 < parts.length; k2++) {
            if (k2) el.appendChild(uiEl({ tag: 'br' }));
            if (parts[k2]) el.appendChild(document.createTextNode(parts[k2]));
          }
        }
      }
    }
    function mdRenderInto(el, blocks) {
      for (const b of blocks) {
        if (b.t === 'hr') { el.appendChild(uiEl({ tag: 'hr' })); continue; }
        if (b.t === 'code') { el.appendChild(uiEl({ tag: 'pre', className: 'xft-ai-code', children: uiEl({ tag: 'code', children: b.text }) })); continue; }
        let wrap;
        if (b.t === 'h') wrap = uiEl({ tag: 'h' + Math.min(4, Math.max(2, b.level)) });
        else if (b.t === 'quote') wrap = uiEl({ tag: 'blockquote' });
        else if (b.t === 'ul' || b.t === 'ol') {
          wrap = uiEl({ tag: b.t });
          for (const item of b.items) { const li = uiEl({ tag: 'li' }); mdInlineInto(li, item); wrap.appendChild(li); }
          el.appendChild(wrap);
          continue;
        } else wrap = uiEl({ tag: 'p' });
        mdInlineInto(wrap, b.segs);
        el.appendChild(wrap);
      }
    }
    function uiRichText(target, blocks) {
      const into = target === undefined || target === null ? document.createDocumentFragment() : target;
      if (into.replaceChildren) into.replaceChildren();
      mdRenderInto(into, blocks || []);
      return into;
    }

    // ---- uiComposer: the AI input bar (0.38.0) ----
    // placeholder, value (the draft; typing updates it — call sites read
    // .value on the bar's textarea, never write it), sendLabel, sendIcon,
    // sendTitle (the send button), disabled (true = a request is in flight:
    // the button is the Stop control and a click runs onStop; Enter still
    // runs onSend — the call site decides what a pending Enter means), onSend
    // (Enter without Shift, or the button), onStop. Structure: textarea +
    // one icon-only uiButton (xft-ai-send), never rebuilt
    function uiComposer(props) {
      const p = props || {};
      const st = { placeholder: null, value: '', sendLabel: '', sendIcon: null, sendTitle: null, disabled: false, onSend: null, onStop: null };
      const ta = uiTextArea({ rows: 2, placeholder: p.placeholder, value: p.value, onInput: () => { st.value = ta.value; }, onKeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); st.value = ta.value; if (st.onSend) st.onSend(); } } });
      const btn = uiButton({ iconOnly: true, className: 'xft-btn xft-ai-send', onClick: () => { if (st.disabled) { if (st.onStop) st.onStop(); } else if (st.onSend) st.onSend(); } });
      const el = uiEl({ ui: false, tag: 'div', className: 'xft-ai-bar', children: [ta, btn] });
      el.ui = (patch) => {
        if (patch === undefined) return st;
        const q = patch || {};
        Object.assign(st, q);
        if ('placeholder' in q || 'value' in q) ta.ui({ placeholder: st.placeholder, value: st.value });
        if ('sendLabel' in q || 'sendIcon' in q || 'sendTitle' in q) btn.ui({ label: st.sendLabel, icon: st.sendIcon, title: st.sendTitle });
      };
      el.ui(p);
      return el;
    }

    // test hook (the probes' only way to reach main()-scope functions):
    // the component constructors, for the contract checks in tests/ui-headless.mjs
    window.__XFT_UI_FOR_TESTS = { uiEl, uiIcon, uiSpinner, uiText, uiBadge, uiButton, uiLayout, uiProgress, uiProgressRow, uiNote, uiEmpty, uiTextInput, uiTextArea, uiCheckbox, uiField, uiCollapsible, uiTabs, uiMenu, uiEdgeTab, uiIconBox, uiGroupHeader, uiLinkRow, uiMedia, uiMediaFrame, uiTable, uiSurface, uiMessage, uiRichText, uiCaret, uiComposer };
