import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';

const rootDir = path.resolve(import.meta.dirname, '..');
mkdirSync(path.join(rootDir, '.tmp'), { recursive: true });
const outDir = mkdtempSync(path.join(rootDir, '.tmp', 'remote-draft-fencing-'));
test.after(() => rmSync(outDir, { recursive: true, force: true }));

function createMinimalDom() {
  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
      this.target = null;
      this.currentTarget = null;
      this.eventPhase = 0;
      this.isTrusted = false;
      this.timeStamp = Date.now();
      this._stopped = false;
      this._stoppedImmediate = false;
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    stopPropagation() { this._stopped = true; }
    stopImmediatePropagation() { this._stopped = true; this._stoppedImmediate = true; }
  }

  class MiniNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.childNodes = [];
      this._listeners = new Map();
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
    }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument || cur.nodeType === 9) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) return this.appendChild(child);
      child.parentNode = this;
      this.childNodes.splice(idx, 0, child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    replaceChildren(...nodes) {
      for (const child of [...this.childNodes]) this.removeChild(child);
      for (const node of nodes) this.appendChild(node);
    }
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!this._listeners.has(key)) this._listeners.set(key, []);
      const list = this._listeners.get(key);
      if (!list.includes(fn)) list.push(fn);
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      const list = this._listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      event.target = this;
      const chain = [];
      let cur = this;
      while (cur) {
        chain.push(cur);
        cur = cur.parentNode;
      }
      const win = this.ownerDocument?.defaultView;
      if (win) chain.push(win);
      // Capture phase
      for (let i = chain.length - 1; i >= 0; i--) {
        if (event._stopped) break;
        const node = chain[i];
        event.currentTarget = node;
        event.eventPhase = i === 0 ? 2 : 1;
        for (const fn of [...(node._listeners?.get(`${event.type}:c`) ?? [])]) {
          if (event._stoppedImmediate) break;
          fn.call(node, event);
        }
      }
      // Target + bubble phase
      for (let i = 0; i < chain.length; i++) {
        if (event._stopped) break;
        if (i > 0 && !event.bubbles) break;
        const node = chain[i];
        event.currentTarget = node;
        event.eventPhase = i === 0 ? 2 : 3;
        for (const fn of [...(node._listeners?.get(`${event.type}:b`) ?? [])]) {
          if (event._stoppedImmediate) break;
          fn.call(node, event);
        }
      }
      return !event.defaultPrevented;
    }
  }

  class MiniText extends MiniNode {
    constructor(data, ownerDocument) {
      super(3, ownerDocument);
      this._data = String(data);
    }
    get nodeValue() { return this._data; }
    set nodeValue(v) { this._data = String(v); }
    get data() { return this._data; }
    set data(v) { this._data = String(v); }
    get textContent() { return this._data; }
    set textContent(v) { this._data = String(v); }
  }

  class MiniComment extends MiniNode {
    constructor(data, ownerDocument) {
      super(8, ownerDocument);
      this.data = String(data);
    }
    get textContent() { return this.data; }
  }

  function matchesSimpleSelector(el, selector) {
    if (el.nodeType !== 1) return false;
    const trimmed = selector.trim();
    const attrMatch = /^([a-z0-9_-]*)\[([^=\]]+)(?:="([^"]*)")?\]$/i.exec(trimmed);
    if (attrMatch) {
      const [, tag, attr, expected] = attrMatch;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      return expected === undefined ? true : el.getAttribute(attr) === expected;
    }
    if (trimmed.startsWith('.')) {
      return el.className.split(/\s+/).includes(trimmed.slice(1));
    }
    if (trimmed.startsWith('#')) {
      return el.getAttribute('id') === trimmed.slice(1);
    }
    return el.tagName.toLowerCase() === trimmed.toLowerCase();
  }

  function queryAll(root, selector) {
    const out = [];
    const parts = selector.trim().split(/\s+/);
    function visit(node) {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (matchesSimpleSelector(child, parts[parts.length - 1])) {
            let ok = true;
            if (parts.length > 1) {
              let ancestor = child.parentElement;
              for (let i = parts.length - 2; i >= 0; i--) {
                while (ancestor && !matchesSimpleSelector(ancestor, parts[i])) {
                  ancestor = ancestor.parentElement;
                }
                if (!ancestor) { ok = false; break; }
                ancestor = ancestor.parentElement;
              }
            }
            if (ok) out.push(child);
          }
          visit(child);
        }
      }
    }
    visit(root);
    return out;
  }

  class MiniElement extends MiniNode {
    constructor(tagName, ownerDocument, namespaceURI = 'http://www.w3.org/1999/xhtml') {
      super(1, ownerDocument);
      this.tagName = namespaceURI === 'http://www.w3.org/1999/xhtml' ? tagName.toUpperCase() : tagName;
      this.nodeName = this.tagName;
      this.localName = tagName.toLowerCase();
      this.namespaceURI = namespaceURI;
      this._attrs = new Map();
      this.style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      };
      this.dataset = new Proxy({}, {
        get: (_, prop) => this._attrs.get('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase())),
        set: (_, prop, val) => { this.setAttribute('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(val)); return true; },
      });
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cls) set.delete(c);
          this.className = [...set].join(' ');
        },
        contains: c => this.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const has = this.classList.contains(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
          return next;
        },
      };
      this.scrollTop = 0;
      this.scrollHeight = 100;
      this.clientHeight = 100;
      this.oninput = null;
      this.onchange = null;
    }
    get id() { return this.getAttribute('id') ?? ''; }
    set id(v) { this.setAttribute('id', String(v)); }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(v) { this.setAttribute('class', String(v)); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
    get inert() { return this.hasAttribute('inert'); }
    set inert(v) { if (v) this.setAttribute('inert', ''); else this.removeAttribute('inert'); }
    get type() { return this.getAttribute('type') ?? (this.tagName === 'BUTTON' ? 'submit' : ''); }
    set type(v) { this.setAttribute('type', String(v)); }
    get href() { return this.getAttribute('href') ?? ''; }
    set href(v) { this.setAttribute('href', String(v)); }
    get textContent() {
      return this.childNodes.map(c => c.textContent ?? '').join('');
    }
    set textContent(v) {
      this.replaceChildren(new MiniText(v, this.ownerDocument));
    }
    get innerHTML() { return this.textContent; }
    set innerHTML(v) { this.replaceChildren(v ? new MiniText(v, this.ownerDocument) : undefined); if (!v) this.childNodes = []; }
    setAttribute(name, value) { this._attrs.set(name.toLowerCase(), String(value)); }
    setAttributeNS(_ns, name, value) { this._attrs.set(name.toLowerCase(), String(value)); }
    getAttribute(name) { return this._attrs.has(name.toLowerCase()) ? this._attrs.get(name.toLowerCase()) : null; }
    hasAttribute(name) { return this._attrs.has(name.toLowerCase()); }
    removeAttribute(name) { this._attrs.delete(name.toLowerCase()); }
    focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
    blur() { if (this.ownerDocument?.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
    click() {
      if (this.disabled) return;
      const ev = new MiniEvent('click', { bubbles: true, cancelable: true });
      this.dispatchEvent(ev);
      if (!ev.defaultPrevented && this.tagName === 'BUTTON' && this.type === 'submit') {
        let cur = this.parentElement;
        while (cur && cur.tagName !== 'FORM') cur = cur.parentElement;
        if (cur) cur.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }));
      }
    }
    getBoundingClientRect() { return { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 }; }
    querySelector(sel) { return queryAll(this, sel)[0] ?? null; }
    querySelectorAll(sel) { return queryAll(this, sel); }
  }

  class MiniInputElement extends MiniElement {
    constructor(tagName, ownerDocument) {
      super(tagName, ownerDocument);
      this._value = '';
      this.defaultValue = '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
    get value() { return this._value; }
    set value(v) { this._value = String(v); }
  }

  class MiniTextAreaElement extends MiniInputElement {
    constructor(ownerDocument) { super('textarea', ownerDocument); }
    get type() { return 'textarea'; }
    get value() { return this._value; }
    set value(v) { this._value = String(v); }
  }

  class MiniIFrameElement extends MiniElement {}
  class MiniShadowRoot extends MiniNode {}

  class MiniDocument extends MiniNode {
    constructor() {
      super(9, null);
      this.ownerDocument = this;
      this.documentElement = new MiniElement('html', this);
      this.head = new MiniElement('head', this);
      this.body = new MiniElement('body', this);
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
      this.appendChild(this.documentElement);
      this.activeElement = this.body;
      this.nodeName = '#document';
      this.oninput = null;
      this.onchange = null;
    }
    createElement(tag) {
      const lower = tag.toLowerCase();
      if (lower === 'textarea') return new MiniTextAreaElement(this);
      if (lower === 'input' || lower === 'select') return new MiniInputElement(lower, this);
      return new MiniElement(lower, this);
    }
    createElementNS(ns, tag) { return new MiniElement(tag, this, ns); }
    createTextNode(text) { return new MiniText(text, this); }
    createComment(text) { return new MiniComment(text, this); }
    getElementById(id) { return this.querySelector(`#${id}`); }
    querySelector(sel) { return queryAll(this.documentElement, sel)[0] ?? null; }
    querySelectorAll(sel) { return queryAll(this.documentElement, sel); }
  }

  const document = new MiniDocument();
  const storage = new Map();
  const localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: k => { storage.delete(k); },
  };
  const winListeners = new Map();
  const window = {
    document,
    localStorage,
    navigator: { language: 'en-US', userAgent: 'Mozilla/5.0' },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    requestAnimationFrame: fn => globalThis.setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: id => globalThis.clearTimeout(id),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!winListeners.has(key)) winListeners.set(key, []);
      winListeners.get(key).push(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      const list = winListeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    _listeners: winListeners,
    Event: MiniEvent,
    CustomEvent: MiniEvent,
    MouseEvent: MiniEvent,
    KeyboardEvent: MiniEvent,
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    SVGElement: MiniElement,
    HTMLIFrameElement: MiniIFrameElement,
    ShadowRoot: MiniShadowRoot,
    HTMLInputElement: MiniInputElement,
    HTMLTextAreaElement: MiniTextAreaElement,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  document.defaultView = window;
  return { window, document, MiniEvent, MiniTextAreaElement, MiniInputElement };
}

async function bundleRemoteModules() {
  const outfile = path.join(outDir, 'remote-bundle.mjs');
  await build({
    stdin: {
      contents: `
        export { createHarnessWebSession, RemoteFrame } from './src/remote/mount.tsx';
        export { RemoteSessions } from './src/remote/sessions.tsx';
        export { I18nProvider } from './src/i18n.ts';
        export { AppThemeProvider } from './src/theme.ts';
      `,
      resolveDir: rootDir,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile,
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    plugins: [{
      name: 'empty-css',
      setup(b) {
        b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'css' }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

function setTextareaValue(dom, el, value) {
  const proto = el instanceof dom.MiniTextAreaElement ? dom.MiniTextAreaElement.prototype : dom.MiniInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new dom.MiniEvent('input', { bubbles: true }));
  el.dispatchEvent(new dom.MiniEvent('change', { bubbles: true }));
}

async function flush(turns = 6) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
    });
  }
}

test('RemoteFrame wires Web carrier contract and RemoteSessions preserves drafts, disables mutations offline, fences in-flight sends, and clears busy on catalog abort', async () => {
  const mountSource = await readFile(path.join(rootDir, 'src/remote/mount.tsx'), 'utf8');
  assert.match(mountSource, /credentialMode:\s*'same-origin-cookie'/);
  assert.match(mountSource, /retainWebView/);
  assert.match(mountSource, /externalAccountControl/);
  assert.match(mountSource, /NimiConnectionTrigger/);
  assert.match(mountSource, /introductionUrl:\s*'\/apps\/harness\?from=harness'/);
  assert.doesNotMatch(mountSource, /key=\{scope\.viewKey\}/);

  const remoteFiles = ['mount.tsx', 'sessions.tsx', 'session-input.tsx', 'session-decision.tsx', 'session-files.tsx'];
  for (const name of remoteFiles) {
    const content = await readFile(path.join(rootDir, 'src/remote', name), 'utf8');
    assert.doesNotMatch(content, /\binert=/, `${name} must not apply inert`);
  }

  const dom = createMinimalDom();
  const prevGlobals = {};
  const injected = {
    window: dom.window,
    document: dom.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    SVGElement: dom.window.SVGElement,
    HTMLIFrameElement: dom.window.HTMLIFrameElement,
    ShadowRoot: dom.window.ShadowRoot,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    Event: dom.MiniEvent,
    CustomEvent: dom.MiniEvent,
    MouseEvent: dom.MiniEvent,
    KeyboardEvent: dom.MiniEvent,
    getComputedStyle: dom.window.getComputedStyle,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [k, v] of Object.entries(injected)) {
    prevGlobals[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  }

  const { createRoot } = await import('react-dom/client');
  const mod = await bundleRemoteModules();
  const container = dom.document.createElement('div');
  dom.document.body.appendChild(container);
  const root = createRoot(container);

  try {
    const storageDocs = new Map();
    const submitCalls = [];
    let submitBehavior = 'hang';
    let catalogHang = false;
    const listeners = new Set();

    function makeScope(viewKey) {
      const controller = new AbortController();
      const client = {
        storage: {
          async readJson(key) {
            if (!storageDocs.has(key)) {
              const err = new Error('not found');
              err.reasonCode = 'APP_STORAGE_ENTRY_NOT_FOUND';
              throw err;
            }
            return { value: structuredClone(storageDocs.get(key)) };
          },
          async writeJson(key, value) {
            storageDocs.set(key, structuredClone(value));
            return { value };
          },
        },
        integration: {
          async listCatalog() {
            if (catalogHang) return new Promise(() => {});
            return [{
              integrationId: 'ai.nimi.harness.sessions.v1',
              targetRef: 'pc-target-1',
              displayName: 'Workstation',
              available: true,
              permittedOperations: [
                'session.list', 'session.getHistory', 'session.submit',
                'session.importAttachment', 'session.observeProgress',
                'session.reviewDecision', 'session.resolveDecision',
              ],
            }];
          },
          async invoke({ operation, inputJson }) {
            const input = JSON.parse(inputJson);
            if (operation === 'session.list') {
              return { status: 'completed', resultJson: JSON.stringify({ sessions: [{ id: 's-1', title: 'Build fix' }], nextOffset: null }) };
            }
            if (operation === 'session.getHistory') {
              return { status: 'completed', resultJson: JSON.stringify({ entries: [{ id: 'm-1', role: 'assistant', text: 'Ready to inspect logs.' }], nextCursor: null }) };
            }
            if (operation === 'session.reviewDecision') {
              return {
                status: 'completed',
                resultJson: JSON.stringify({
                  state: 'review', taskId: 42, revision: 'r1', tool: 'edit_file',
                  title: 'Edit build config', argumentsJson: '{"path":"package.json"}',
                }),
              };
            }
            if (operation === 'session.submit') {
              submitCalls.push(input);
              if (submitBehavior === 'hang') return new Promise(() => {});
              if (submitBehavior === 'reject-busy') {
                return { status: 'failed', errorCode: 'SESSION_BUSY', resultJson: '' };
              }
              return { status: 'completed', resultJson: JSON.stringify({ requestId: input.requestId }) };
            }
            throw new Error(`Unexpected operation ${operation}`);
          },
          subscribeSnapshots() {
            return (async function* () {
              yield { resultJson: JSON.stringify({ stage: 'waiting', turn: 1, text: '', truncated: false, hasPendingDecision: true }) };
              await new Promise(() => {});
            })();
          },
        },
      };
      return { controller, scope: { viewKey, client, signal: controller.signal } };
    }

    // 1. Verify busy clears cleanly if listCatalog() aborts when scope becomes null.
    catalogHang = true;
    const initial = makeScope('conn-0');
    const identity = { status: 'signed-in', user: { displayName: 'Alice' }, viewKey: 'id-1', signal: new AbortController().signal };
    let snapshot = {
      identity,
      runtime: { status: 'connected', scope: initial.scope },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'web-view-1', scope: initial.scope },
    };
    const session = {
      officialWebBaseUrl: 'https://nimi.ai',
      getSnapshot: () => snapshot,
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      start: async () => {},
      acceptCallback: async () => false,
      recheck: async () => {},
      connectRuntime: async () => {},
      cancelSignIn() {},
      disconnectRuntime() {},
      suspendRuntime() {},
      dispose() {},
      account: { kind: 'app-session', signIn: async () => {}, signOut: async () => {} },
    };
    const updateSnapshot = async next => {
      snapshot = next;
      await act(async () => { for (const fn of listeners) fn(); });
      await flush();
    };

    await act(async () => {
      root.render(React.createElement(mod.AppThemeProvider, null,
        React.createElement(mod.I18nProvider, null,
          React.createElement(mod.RemoteFrame, { session }))));
    });
    await flush();

    // Drop connection while listCatalog() is still pending.
    initial.controller.abort();
    await updateSnapshot({
      ...snapshot,
      runtime: { status: 'recovering' },
      webView: { viewKey: 'web-view-1', scope: null },
    });
    // Reconnect with working listCatalog(): busy must NOT be stuck true!
    catalogHang = false;
    const first = makeScope('conn-1');
    await updateSnapshot({
      ...snapshot,
      runtime: { status: 'connected', scope: first.scope },
      webView: { viewKey: 'web-view-1', scope: first.scope },
    });
    const refreshBtn = dom.document.querySelector('button[aria-label="Refresh"]');
    assert.ok(refreshBtn, 'refresh button should render');
    assert.equal(refreshBtn.disabled, false, 'busy must not remain stuck true after aborted listCatalog');

    // Open session "Build fix".
    const sessionBtn = dom.document.querySelectorAll('button').find(b => b.textContent.includes('Build fix'));
    assert.ok(sessionBtn, 'session row should render');
    await act(async () => { sessionBtn.click(); });
    await flush();

    // Open tool review feedback editor and type feedback before disconnect.
    const requestChangesBtn = dom.document.querySelectorAll('button').find(b => b.textContent.includes('Request changes'));
    assert.ok(requestChangesBtn, 'tool review card should render');
    await act(async () => { requestChangesBtn.click(); });
    await flush();
    const reviewTextarea = dom.document.querySelector('.harness-decision-feedback textarea');
    assert.ok(reviewTextarea, 'review feedback textarea should render');
    await act(async () => { setTextareaValue(dom, reviewTextarea, 'Keep existing script'); });

    // Type draft into composer and click Send (hangs in flight).
    const composerTextarea = dom.document.querySelector('.harness-remote-composer__input');
    assert.ok(composerTextarea, 'composer textarea should render');
    await act(async () => { setTextareaValue(dom, composerTextarea, 'Run unit tests'); });
    const sendBtn = dom.document.querySelector('.harness-remote-composer button[type="submit"]');
    assert.ok(sendBtn, 'send button should exist');
    assert.equal(sendBtn.disabled, false, `send button should be enabled while connected (value=${JSON.stringify(composerTextarea.value)}, body=${JSON.stringify(dom.document.body.textContent)})`);
    await act(async () => { sendBtn.click(); });
    await flush();
    assert.equal(submitCalls.length, 1, 'initial send invokes session.submit once');

    // 2. Transient disconnect mid-send: abort scope1 and set webView.scope = null.
    first.controller.abort();
    await updateSnapshot({
      ...snapshot,
      runtime: { status: 'recovering' },
      webView: { viewKey: 'web-view-1', scope: null },
    });

    // Unknown-outcome notice must appear IMMEDIATELY while disconnected.
    const unconfirmedBanner = dom.document.querySelector('[data-send-unconfirmed="true"]');
    assert.ok(unconfirmedBanner, 'unknown-outcome notice must display immediately while disconnected');
    assert.match(unconfirmedBanner.textContent, /Connection dropped while sending/i);

    // Zero inert anywhere, draft & review textareas stay editable, mutating buttons disabled.
    assert.equal(dom.document.querySelector('[inert]'), null, 'no element may use inert while disconnected');
    assert.equal(dom.document.querySelector('.harness-remote-composer__input'), composerTextarea, 'composer textarea stays mounted');
    assert.equal(composerTextarea.disabled, false, 'draft textarea stays editable while disconnected');
    assert.equal(composerTextarea.value, 'Run unit tests', 'draft text is preserved');
    await act(async () => { setTextareaValue(dom, composerTextarea, 'Run unit tests (edited offline)'); });
    assert.equal(composerTextarea.value, 'Run unit tests (edited offline)', 'draft can be edited while disconnected');

    assert.equal(dom.document.querySelector('.harness-decision-feedback textarea'), reviewTextarea, 'review textarea stays mounted');
    assert.equal(reviewTextarea.disabled, false, 'review feedback textarea stays editable while disconnected');
    await act(async () => { setTextareaValue(dom, reviewTextarea, 'Keep existing script and log diff'); });
    assert.equal(reviewTextarea.value, 'Keep existing script and log diff', 'review feedback can be edited while disconnected');

    const attachBtn = dom.document.querySelectorAll('button').find(b => b.getAttribute('aria-label') === 'Attach file');
    const sendFeedbackBtn = dom.document.querySelector('.harness-decision-feedback button[type="submit"]');
    const retryBtn = unconfirmedBanner.querySelectorAll('button').find(b => b.textContent.includes('Retry send'));
    assert.ok(attachBtn, 'Attach-file button should render');
    assert.equal(sendBtn.disabled, true, 'Send button must be disabled while disconnected');
    assert.equal(attachBtn.disabled, true, 'Attach-file button must be disabled while disconnected');
    assert.equal(sendFeedbackBtn.disabled, true, 'Decision-submit button must be disabled while disconnected');
    assert.equal(retryBtn.disabled, true, 'Retry send button must be disabled while disconnected');

    // 3. Reconnect with fresh scope2: ZERO auto-replay, draft preserved, Send re-enabled.
    const second = makeScope('conn-2');
    await updateSnapshot({
      ...snapshot,
      runtime: { status: 'connected', scope: second.scope },
      webView: { viewKey: 'web-view-1', scope: second.scope },
    });
    assert.equal(submitCalls.length, 1, 'reconnect must NOT auto-replay unknown-outcome send');
    assert.equal(composerTextarea.value, 'Run unit tests (edited offline)', 'offline draft edit survives reconnect');
    assert.equal(sendBtn.disabled, false, 'Send button re-enables after reconnect');
    assert.ok(dom.document.querySelector('[data-send-unconfirmed="true"]'), 'unknown-outcome notice remains until resolved or dismissed');

    // 4. Non-transport rejection clears unconfirmed and displays definite error.
    submitBehavior = 'reject-busy';
    const liveRetryBtn = dom.document.querySelector('[data-send-unconfirmed="true"]').querySelectorAll('button').find(b => b.textContent.includes('Retry send'));
    await act(async () => { liveRetryBtn.click(); });
    await flush();
    assert.equal(submitCalls.length, 2, 'manual retry sends once with preserved requestId');
    assert.equal(submitCalls[1].requestId, submitCalls[0].requestId, 'manual retry reuses idempotent requestId');
    assert.equal(dom.document.querySelector('[data-send-unconfirmed="true"]'), null, 'non-transport rejection clears unconfirmed notice');
    assert.ok(dom.document.body.textContent.includes('SESSION_BUSY'), 'non-transport rejection displays error');

    // 5. Signed-out gate unmounts retained view and exposes Harness introduction link.
    await updateSnapshot({
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    });
    assert.equal(dom.document.querySelector('.harness-remote-composer__input'), null, 'signed-out gate unmounts retained session');
    const introLink = dom.document.querySelectorAll('a').find(a => a.href === 'https://nimi.ai/apps/harness?from=harness');
    assert.ok(introLink, 'signed-out gate links to /apps/harness?from=harness');
  } finally {
    await act(async () => { root.unmount(); });
    for (const [k, desc] of Object.entries(prevGlobals)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});
