// rt-ui: UI components: uiEl, uiIcon, uiSpinner, uiText, uiBadge, uiButton, uiLayout — the only element-creation site; el.ui(patch) updates never rebuild nodes.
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
    // value, icon, tone, size, weight, numeric, truncate, align, title, grow
    function uiText(props) {
      const p = props || {};
      const tn = document.createTextNode('');
      const el = uiEl({ tag: 'span', className: 'xft-text', children: tn });
      const state = { anchor: tn, tn, icon: null, iconNode: null };
      const st = { value: '', icon: null, tone: null, size: null, weight: null, numeric: false, truncate: false, align: null, title: null, grow: false };
      let last = null;
      el.ui = (patch) => {
        if (patch === undefined) return st;
        Object.assign(st, patch || {});
        uiIconText(state, { value: st.value, icon: st.icon });
        const cls = ['xft-text'].concat(uiToneClasses(st, ['tone', 'size', 'weight', 'numeric', 'truncate', 'align', 'grow'])).join(' ');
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

    // test hook (the probes' only way to reach main()-scope functions):
    // the component constructors, for the contract checks in tests/ui-headless.mjs
    window.__XFT_UI_FOR_TESTS = { uiEl, uiIcon, uiSpinner, uiText, uiBadge, uiButton, uiLayout };
