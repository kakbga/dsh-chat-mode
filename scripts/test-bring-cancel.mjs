// 「带入工作」取消/异步竞态回归：不再在用户取消后填入旧草稿，也不让迟到结果覆盖新输入。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const marker = "return { inject: ['slots'], apply };";
assert.equal(source.split(marker).length, 2);
const instrumented = source.replace(
  marker,
  'return { state, prefs, button, ACCENT_COLOR, openBringDialog, closeBringDialog, submitBring, readClipboardIntoDialog, setComposerBridge: (value) => { composerBridge = value; } };',
);
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  let api;
  const timers = new Map();
  let timerSeq = 0;
  let clipboardText = '';
  let pendingClipboard = null;
  const inserted = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: value => [value, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  const windowObj = {
    __ModuleLoader__: { load: definition => { api = definition.factory(() => React); } },
  };
  const sandbox = {
    window: windowObj,
    document: {},
    navigator: {
      clipboard: {
        readText() {
          if (pendingClipboard) return pendingClipboard;
          return Promise.resolve(clipboardText);
        },
      },
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    URL,
    console,
    setTimeout(fn, ms) {
      const id = ++timerSeq;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  vm.runInNewContext(instrumented, sandbox);
  api.setComposerBridge({
    mounted: true,
    sessionId: 'fixture-session',
    actions: {
      captureInsertion: () => ({ placement: 'fixture' }),
      insertText(text) {
        inserted.push(text);
        return true;
      },
    },
  });
  return {
    api, inserted, timers,
    runTimers() {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.fn();
      }
    },
    setClipboard(text) { clipboardText = text; },
    blockClipboard() {
      let finish;
      pendingClipboard = new Promise(resolve => { finish = resolve; });
      return value => {
        pendingClipboard = null;
        finish(value);
      };
    },
  };
}

test('确认带入后马上取消，不再把已取消的草稿插入工作输入框', async () => {
  const s = setup();
  s.api.openBringDialog('');
  s.api.state.bring.text = 'CANCELLED DRAFT';
  s.api.submitBring();
  assert.equal(s.inserted.length, 0);
  s.api.closeBringDialog();
  s.runTimers();
  await flush();
  assert.deepEqual(s.inserted, []);
});

test('取消或成功关闭带入对话框会清掉内存里的正文', async () => {
  const s = setup();
  s.api.openBringDialog('');
  s.api.state.bring.text = 'SENSITIVE DRAFT';
  s.api.closeBringDialog();
  assert.equal(s.api.state.bring.text, '');

  s.api.openBringDialog('');
  s.api.state.bring.text = 'INSERTED DRAFT';
  s.api.submitBring();
  s.runTimers();
  await flush();
  assert.deepEqual(s.inserted, ['INSERTED DRAFT']);
  assert.equal(s.api.state.bring.text, '');
});

test('迟到的剪贴板结果不会覆盖用户随后输入的文字', async () => {
  const s = setup();
  s.api.openBringDialog('');
  const finish = s.blockClipboard();
  s.api.readClipboardIntoDialog();
  s.api.state.bring.text = 'USER EDIT';
  finish('CLIPBOARD TEXT');
  await flush();
  assert.equal(s.api.state.bring.text, 'USER EDIT');
  assert.ok(s.api.state.bring.notice.includes('未覆盖'));
});

test('关闭并重新打开对话框后，旧的剪贴板读取结果会被丢弃', async () => {
  const s = setup();
  s.api.openBringDialog('');
  const finish = s.blockClipboard();
  s.api.readClipboardIntoDialog();
  s.api.closeBringDialog();
  s.api.openBringDialog('');
  finish('OLD CLIPBOARD TEXT');
  await flush();
  assert.equal(s.api.state.bring.text, '');
});

test('确认带入这类主按钮使用强调色底和白色文字，深色主题下不会白底白字', () => {
  const s = setup();
  const primary = s.api.button('确认带入（不发送）', () => {}, { active: true });
  assert.equal(primary.props.style.background, s.api.ACCENT_COLOR);
  assert.equal(primary.props.style.color, '#fff');
  const normal = s.api.button('取消', () => {});
  assert.equal(normal.props.style.background, 'transparent');
});
