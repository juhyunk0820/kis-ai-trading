// Minimal local runtime for the archived *.dc.html mockups.
// The mockups were drawn in a Claude design canvas, whose runtime is not part of this repo.
// This file renders the same markup offline: <x-dc> template, {{expr}} bindings,
// <sc-for list as>, <sc-if value>, onClick handlers and a DCLogic base with setState.
// It is a viewer for the archive only; the app itself never loads it.
(function () {
  class DCLogic {
    constructor(props) { this.props = props || {}; this.state = {}; }
    setState(patch) {
      this.state = Object.assign({}, this.state, typeof patch === 'function' ? patch(this.state) : patch);
      if (this.__render) this.__render();
    }
    renderVals() { return {}; }
  }
  window.DCLogic = DCLogic;

  const get = (scope, expr) => {
    const e = expr.trim();
    if (e === 'true') return true;
    if (e === 'false') return false;
    return e.split('.').reduce((o, k) => (o == null ? undefined : o[k]), scope);
  };
  const whole = /^\{\{([^}]*)\}\}$/;
  const interp = (s, scope) => s.replace(/\{\{([^}]*)\}\}/g, (_, x) => { const v = get(scope, x); return v == null ? '' : String(v); });

  function renderNode(node, scope, out) {
    if (node.nodeType === Node.TEXT_NODE) { out.appendChild(document.createTextNode(interp(node.textContent, scope))); return; }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'sc-for') {
      const m = whole.exec((node.getAttribute('list') || '').trim());
      const list = m ? get(scope, m[1]) : [];
      const as = node.getAttribute('as') || 'item';
      (list || []).forEach((item, index) => {
        const inner = Object.assign(Object.create(scope), { [as]: item, index });
        node.childNodes.forEach((c) => renderNode(c, inner, out));
      });
      return;
    }
    if (tag === 'sc-if') {
      const m = whole.exec((node.getAttribute('value') || '').trim());
      if (m ? get(scope, m[1]) : false) node.childNodes.forEach((c) => renderNode(c, scope, out));
      return;
    }
    const el = document.createElement(tag);
    for (const a of node.attributes) {
      if (a.name.startsWith('hint-')) continue;
      const m = whole.exec(a.value.trim());
      if (/^on[a-z]+$/i.test(a.name)) {
        const fn = m ? get(scope, m[1]) : null;
        if (typeof fn === 'function') el.addEventListener(a.name.slice(2).toLowerCase(), fn);
        continue;
      }
      el.setAttribute(a.name, interp(a.value, scope));
    }
    node.childNodes.forEach((c) => renderNode(c, scope, el));
    out.appendChild(el);
  }

  function boot() {
    const host = document.querySelector('x-dc');
    if (!host) return;
    const helmet = host.querySelector('helmet');
    if (helmet) { while (helmet.firstChild) document.head.appendChild(helmet.firstChild); helmet.remove(); }
    const template = document.createElement('template');
    template.innerHTML = host.innerHTML;
    const script = document.querySelector('script[type="text/x-dc"]');
    let logic = new DCLogic({});
    if (script) {
      const Component = new Function('DCLogic', script.textContent + '\nreturn Component;')(DCLogic);
      const props = JSON.parse(script.getAttribute('data-props') || '{}');
      logic = new Component(props);
    }
    logic.__render = () => {
      const frag = document.createDocumentFragment();
      const scope = Object.assign({}, logic.renderVals() || {});
      template.content.childNodes.forEach((c) => renderNode(c, scope, frag));
      host.replaceChildren(frag);
    };
    logic.__render();
    document.documentElement.dataset.rendered = 'true';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
