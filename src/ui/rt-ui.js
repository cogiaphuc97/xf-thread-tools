// rt-ui: UI components: uiEl, uiIcon, uiSpinner, uiText, uiBadge, uiButton, uiLayout, uiProgress, uiProgressRow, uiNote, uiEmpty, uiTextInput, uiTextArea, uiCheckbox, uiField, uiCollapsible, uiTabs, uiMenu, uiEdgeTab — the only element-creation site; el.ui(patch) updates never rebuild nodes.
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

    // ---- uiIcon: Lucide outline icon (wraps iconEl until it moves here) ----
    // `name` and `size` (px) both patch in place: the svg node is kept and
    // only its paths / inline box change
    function uiIcon(props) {
      const p = typeof props === 'string' ? { name: props } : (props || {});
      const el = iconEl(p.name);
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
      const el = uiEl({ tag: 'span', className: 'xft-spinner', attrs: { 'aria-hidden': 'true' } });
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
      const el = uiEl({ tag: 'span', className: 'xft-text', children: tn });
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
    // label, icon, tone, size, title, corner (center | start | end)
    function uiBadge(props) {
      const p = props || {};
      const tn = document.createTextNode('');
      const el = uiEl({ tag: 'span', className: 'xft-badge', children: tn });
      const state = { anchor: tn, tn, icon: null, iconNode: null };
      const st = { label: '', icon: null, tone: null, size: null, title: null, corner: null };
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        uiIconText(state, { value: st.label, icon: st.icon });
        const cls = ['xft-badge'].concat(uiToneClasses(st, ['tone', 'size', 'corner'])).join(' ');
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
      const b = uiEl({ tag: 'button', attrs: Object.assign({ type: 'button' }, p.attrs || {}) });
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
      const el = uiEl({ tag: 'div', className: 'xft-layout', children: p.children });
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
      const el = uiEl({ tag: 'div', className: 'xft-progress', children: fill });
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
      const el = uiEl({ tag: 'div', className: 'xft-progress-row xft-dlrow', children: [name, bar, pct, meta] });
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
      const el = uiEl({ tag: 'div', className: 'xft-note', children: p.children });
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
      const el = uiEl({ tag: 'div', className: 'xft-empty', children: msg });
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
      const el = uiEl({ tag: 'input', className: 'xft-input' });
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
      const el = uiEl({ tag: 'textarea', className: 'xft-ai-input' });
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
      const el = uiEl({ tag: 'input', attrs: { type: 'checkbox' } });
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
      const el = uiEl({ tag: 'label', className: 'xft-set-row', children: [lab] });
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
      const el = uiEl({ tag: 'details', className: 'xft-set-adv', children: [uiEl({ tag: 'summary', children: tn }), body] });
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
      const el = uiEl({ tag: 'div', className: st.className });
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

    // test hook (the probes' only way to reach main()-scope functions):
    // the component constructors, for the contract checks in tests/ui-headless.mjs
    window.__XFT_UI_FOR_TESTS = { uiEl, uiIcon, uiSpinner, uiText, uiBadge, uiButton, uiLayout, uiProgress, uiProgressRow, uiNote, uiEmpty, uiTextInput, uiTextArea, uiCheckbox, uiField, uiCollapsible, uiTabs, uiMenu, uiEdgeTab };
