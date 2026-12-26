// 聊天网页新窗口链接回归：订阅 DSH 外链桥、交给系统默认浏览器、释放时取消订阅。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const marker = "return { inject: ['slots'], apply };";
assert.equal(source.split(marker).length, 2);
// 只在测试 VM 中暴露内部入口；生产文件的模块接口保持不变。
const instrumented = source.replace(
  marker,
  'return { ensureWebview, releaseWebview, retryWebview, safeExternalUrl, openExternalFromChat, state };',
);
const flush = () => new Promise(resolve => setImmediate(resolve));

async function waitFor(check) {
  for (let i = 0; i < 20; i++) {
    if (check()) return;
    await flush();
  }
  assert.fail('等待异步操作超时');
}

async function setup({ withOpenBridge = true, openThrows = false } = {}) {
  const opened = [];
  const listeners = new Map();
  const calls = { acquired: [], released: [], subscribed: [], unsubscribed: [] };
  const views = [];
  let leaseSeq = 0;
  let api;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: value => [value, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  const windowObj = {
    __ModuleLoader__: { load: definition => { api = definition.factory(() => React); } },
    open: (...args) => {
      if (openThrows) throw new Error('fixture-open-failed');
      opened.push(args);
    },
  };
  const bridge = {
    async acquire(workspace) {
      const lease = 'lease-' + (++leaseSeq);
      calls.acquired.push({ workspace, lease });
      return { lease, partition: 'partition-' + lease };
    },
    async release(lease) {
      calls.released.push(lease);
    },
  };
  if (withOpenBridge) {
    bridge.onOpenRequested = (lease, listener) => {
      calls.subscribed.push(lease);
      let set = listeners.get(lease);
      if (!set) {
        set = new Set();
        listeners.set(lease, set);
      }
      set.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        set.delete(listener);
        calls.unsubscribed.push(lease);
      };
    };
  }
  const createView = () => {
    const handlers = new Map();
    const attrs = {};
    const view = {
      url: 'about:blank',
      attrs,
      addEventListener(name, callback) { handlers.set(name, callback); },
      setAttribute(name, value) {
        attrs[name] = value;
        if (name === 'src') this.url = value;
      },
      fire(name, event) {
        const handler = handlers.get(name);
        if (handler) handler(event);
      },
      getURL() { return this.url; },
      loadURL(url) { this.url = url; return Promise.resolve(); },
      executeJavaScript() { return Promise.resolve(''); },
      reload() {},
    };
    views.push(view);
    return view;
  };
  const sandbox = {
    window: windowObj,
    document: { createElement: tag => { assert.equal(tag, 'webview'); return createView(); } },
    dshDesktop: { protocolVersion: 1, browser: bridge },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    URL,
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  vm.runInNewContext(instrumented, sandbox);
  const container = {
    children: [],
    appendChild(child) {
      this.children.push(child);
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter(item => item !== child);
      child.parentNode = null;
      return child;
    },
  };
  const start = async () => {
    api.ensureWebview(container);
    await waitFor(() => views.length === leaseSeq && leaseSeq > 0);
  };
  return {
    api, windowObj, bridge, opened, listeners, calls, views, container, start,
    request(lease, url) {
      const set = listeners.get(lease);
      assert.ok(set && set.size > 0, '租约 ' + lease + ' 应已订阅');
      for (const listener of [...set]) listener(url);
    },
  };
}

test('取得租约后订阅 onOpenRequested，点击新窗口链接交给系统默认浏览器', async () => {
  const s = await setup();
  await s.start();
  assert.deepEqual(s.calls.acquired, [{ workspace: 'dsh-chat-mode', lease: 'lease-1' }]);
  assert.deepEqual(s.calls.subscribed, ['lease-1']);
  assert.equal(s.views[0].attrs.allowpopups, '');
  assert.equal(s.views[0].attrs.name, 'lease-1');
  assert.equal(s.views[0].attrs.partition, 'partition-lease-1');

  s.request('lease-1', 'https://example.com/article?id=1#part');
  assert.deepEqual(s.opened, [
    ['https://example.com/article?id=1#part', '_blank', 'noopener,noreferrer'],
  ]);
  assert.ok(s.api.state.events.some(event => event.label.includes('外链')));
});

test('只放行 http/https 且不带凭据的地址，拒绝脚本、文件与其他协议', async () => {
  const s = await setup();
  await s.start();
  for (const url of [
    'javascript:alert(1)', 'file:///C:/Windows/win.ini', 'mailto:a@example.com',
    'data:text/html,hello', 'chrome://settings', 'https://user:pass@example.com/', 'not a url',
    null, 42,
  ]) {
    s.request('lease-1', url);
  }
  assert.deepEqual(s.opened, []);
  s.request('lease-1', 'http://example.com/plain');
  assert.deepEqual(s.opened, [
    ['http://example.com/plain', '_blank', 'noopener,noreferrer'],
  ]);
  assert.equal(s.api.safeExternalUrl('https://example.com/a b'), 'https://example.com/a%20b');
});

test('释放 webview 时取消订阅并释放租约，之后请求不再打开', async () => {
  const s = await setup();
  await s.start();
  s.api.releaseWebview();
  await flush();
  assert.deepEqual(s.calls.unsubscribed, ['lease-1']);
  assert.equal(s.listeners.get('lease-1').size, 0);
  assert.deepEqual(s.calls.released, ['lease-1']);
  assert.equal(s.views[0].parentNode, null);
  assert.deepEqual(s.opened, []);
});

test('重建 webview 后新租约生效，旧租约回调不会重复或越权打开', async () => {
  const s = await setup();
  await s.start();
  const oldListenerSet = new Set(s.listeners.get('lease-1'));
  s.api.releaseWebview();
  await flush();
  s.api.retryWebview();
  await waitFor(() => s.views.length === 2);
  assert.deepEqual(s.calls.subscribed, ['lease-1', 'lease-2']);
  for (const listener of oldListenerSet) listener('https://example.com/old-lease');
  assert.deepEqual(s.opened, []);

  s.request('lease-2', 'https://example.com/new-lease');
  assert.deepEqual(s.opened, [
    ['https://example.com/new-lease', '_blank', 'noopener,noreferrer'],
  ]);
  assert.deepEqual(s.calls.released, ['lease-1']);
});

test('旧版 DSH 缺少 onOpenRequested 时仍能创建聊天 webview，并记录诊断提示', async () => {
  const s = await setup({ withOpenBridge: false });
  await s.start();
  assert.equal(s.views.length, 1);
  assert.equal(s.api.state.phase, 'created');
  assert.ok(s.api.state.events.some(event => event.label.includes('未提供外链桥 onOpenRequested')));
  s.api.releaseWebview();
  await flush();
  assert.deepEqual(s.calls.released, ['lease-1']);
});

test('onOpenRequested 注册抛错或 window.open 抛错都不会影响聊天模式本身', async () => {
  const broken = await setup();
  broken.bridge.onOpenRequested = () => { throw new Error('fixture-bridge-failed'); };
  await broken.start();
  assert.equal(broken.views.length, 1);
  assert.equal(broken.api.state.phase, 'created');
  assert.ok(broken.api.state.events.some(event => event.label.includes('外链监听注册失败')));

  const throwing = await setup({ openThrows: true });
  await throwing.start();
  throwing.request('lease-1', 'https://example.com/');
  assert.ok(throwing.api.state.events.some(event => event.label.includes('外链打开失败')));
  assert.equal(throwing.api.openExternalFromChat('https://example.com/'), false);
});

test('acquire 期间释放后，晚到的租约会立即归还且不会创建孤儿 webview', async () => {
  const s = await setup();
  let finishAcquire;
  s.bridge.acquire = () => new Promise(resolve => { finishAcquire = resolve; });
  s.api.ensureWebview(s.container);
  await flush();
  assert.equal(typeof finishAcquire, 'function');
  s.api.releaseWebview();
  finishAcquire({ lease: 'late-lease', partition: 'late-partition' });
  await flush();
  await flush();
  assert.equal(s.views.length, 0);
  assert.equal(s.container.children.length, 0);
  assert.deepEqual(s.calls.released, ['late-lease']);
});

test('acquire 失败会撤掉加载遮罩；子框架失败不算整页失败', async () => {
  const failed = await setup();
  failed.bridge.acquire = async () => { throw new Error('fixture-acquire-failed'); };
  failed.api.ensureWebview(failed.container);
  await waitFor(() => failed.api.state.phase === 'failed');
  assert.equal(failed.api.state.mask, false);

  const s = await setup();
  await s.start();
  s.views[0].fire('dom-ready');
  await flush();
  s.views[0].fire('did-fail-load', { isMainFrame: false, errorCode: -106 });
  assert.notEqual(s.api.state.phase, 'failed');
  assert.equal(s.api.state.counters.fail, 0);
  s.views[0].fire('did-stop-loading');
  assert.equal(s.api.state.phase, 'ready');
});

test('主框架加载失败后重试会重建 webview，后续成功加载可恢复状态', async () => {
  const s = await setup();
  await s.start();
  s.views[0].fire('dom-ready');
  await flush();
  s.views[0].fire('did-stop-loading');
  assert.equal(s.api.state.phase, 'ready');

  s.views[0].fire('did-fail-load', { isMainFrame: true, errorCode: -106 });
  assert.equal(s.api.state.phase, 'failed');
  assert.equal(s.api.state.mask, false);
  s.views[0].fire('did-finish-load');
  assert.equal(s.api.state.phase, 'ready');
  assert.equal(s.api.state.error, '');

  s.views[0].fire('did-fail-load', { isMainFrame: true, errorCode: -106 });
  s.api.retryWebview();
  await waitFor(() => s.views.length === 2);
  assert.equal(s.calls.acquired.length, 2);
  assert.deepEqual(s.calls.released, ['lease-1']);
});

test('包名、bundle 引用、客户端模块 id 与仓库元数据统一为个人维护版', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.equal(manifest.name, '@kakbga/dsh-chat-mode');
  assert.ok(patch.includes("name: '@kakbga/dsh-chat-mode'"));
  assert.ok(source.includes("id: '@kakbga/dsh-chat-mode'"));
  assert.ok(String(manifest.repository.url).includes('github.com/kakbga/dsh-chat-mode'));
  assert.ok(manifest.homepage.includes('github.com/kakbga/dsh-chat-mode'));
  assert.ok(manifest.bugs.url.includes('github.com/kakbga/dsh-chat-mode'));
});
