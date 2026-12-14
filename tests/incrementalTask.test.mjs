import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mockTabStorage, taskProgressView } from './helpers/taskStorage.mjs';

function harness(options = {}) {
  const records = {};
  const saved = taskProgressView(records);
  const timers = new Map(); let seq = 0;
  const source = fs.readFileSync(new URL('../src/composables/useIncrementalTask.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/, '').replace('export const useIncrementalTask', 'const useIncrementalTask');
  const bitable = { bridge: { setData: async (key, value) => { records[key] = structuredClone(value); }, getData: async key => (key === undefined ? saved.test : records[key]) ?? null },
    base: { getSelection: async () => ({ baseId: 'base' }) } };
  const create = new Function('bitable', 'setTimeout', 'clearTimeout', `${source}; return useIncrementalTask;`)(bitable,
    (fn, delay) => { const id = ++seq; timers.set(id, { fn, delay }); return id; }, id => timers.delete(id));
  const calls = [], finished = [], errors = [];
  let batches = [[{ id: 'one' }], []];
  const task = create({ storageKey: 'test', getStatus: async () => ({ status: 3, cancel_requested: true }),
    isTerminal: status => status.status === 3,
    getResults: async () => { const items = batches.shift() || []; return { items, next_cursor: items.length ? 'cursor-1' : '', has_more: false }; },
    writeBatch: async () => calls.push('write'),
    onFinish: (_, task) => finished.push(task.writtenCount), onError: error => errors.push(error), ...options });
  return { task, create, calls, finished, errors, bitable, timers, saved: () => saved.test ?? null,
    tick: async () => { const [id, timer] = [...timers].find(([, timer]) => timer.delay < 60000); timers.delete(id); await timer.fn(); } };
}

test('未配置等待时间的入口仍在 10 分钟无进度后暂停', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const h = harness({
    getStatus: async () => ({ status: 0, processed: 0 }),
    getResults: async () => ({ items: [] }),
  });
  try {
    await h.task.start({ taskId: 'original' });
    now += 10 * 60 * 1000 - 1;
    await h.tick();
    assert.ok(h.task.getActiveTask());
    now++;
    await h.tick();
    assert.equal(h.task.getActiveTask(), null);
    assert.equal(h.errors[0]?.message, '任务超过 10 分钟没有进度更新，请稍后重试');
    assert.equal(h.saved().taskId, 'original');
  } finally { h.task.stop(); }
});

test('暂停且尚未选定输出表也能结束，后台仍在执行时先等待停止确认', async () => {
  let status = { status: 0 };
  const cancelled = [];
  const h = harness({
    getStatus: async () => status,
    isTerminal: value => [1, 2, 3].includes(value.status),
    writeBatch: async () => { throw new Error('保存任务进度失败'); },
    requestStop: async task => {
      cancelled.push(task.taskId);
      status = { status: 0, cancel_requested: true };
      return status;
    },
  });
  await h.task.start({ taskId: 'old', targetTableId: '' });
  const end = h.errors[0].endPausedTask;
  assert.equal(typeof end, 'function');
  await assert.rejects(end(), /任务正在停止/);
  assert.deepEqual(cancelled, ['old']);
  assert.equal(h.saved().taskId, 'old');
  await assert.rejects(end(), /任务正在停止/);
  assert.deepEqual(cancelled, ['old'], '确认停止前不重复发取消请求');
  status = { status: 3 };
  assert.equal(await end(), true);
  assert.equal(await h.task.resume(), false);
  assert.deepEqual(h.saved(), {});
});

test('新建表后第一次保存返回失败，结束仍认领原任务并保护其他任务', async () => {
  let status = { status: 0 };
  const cancelled = [];
  const h = harness({
    getStatus: async () => status,
    isTerminal: value => [1, 2, 3].includes(value.status),
    writeBatch: async (_, task, { saveProgress }) => {
      // 聚合评论只记录 targetTableId，其他入口可能还记录 initializingTableId。
      task.targetTableId = 'new-table';
      await saveProgress();
      assert.fail('写前保存失败不可写入');
    },
    requestStop: async task => {
      cancelled.push(task.taskId);
      return { status: 0, cancel_requested: true };
    },
  });
  const setData = h.bitable.bridge.setData;
  h.bitable.bridge.setData = (key, value) => key === 'test:progress:base:old:0' && value.targetTableId === 'new-table'
    ? false : setData(key, value);
  await h.task.submit(async () => ({ taskId: 'old', targetTableId: '' }));
  assert.match(h.errors[0]?.message, /保存任务进度失败/);
  const end = h.errors[0].endPausedTask;
  const initial = await h.bitable.bridge.getData('test');
  assert.equal(initial.targetTableId, '');
  for (const change of [{ taskId: 'other' }, { baseId: 'other' }, { retryGeneration: 1 }, { targetTableId: 'other-table' }]) {
    await setData('test', { ...initial, ...change });
    await assert.rejects(end(), /任务进度已变化/);
    assert.deepEqual(await h.bitable.bridge.getData('test'), { ...initial, ...change });
  }
  assert.deepEqual(cancelled, []);
  await setData('test', initial);
  await assert.rejects(end(), /任务正在停止/);
  assert.deepEqual(cancelled, ['old']);
  status = { status: 3 };
  assert.equal(await end(), true);
  assert.equal(await h.task.resume(), false);
  assert.deepEqual(h.saved(), {});
});

for (const [entry, checkpoint] of Object.entries({
  作品搜索: { pendingWrite: true, pendingWriteCount: 2 },
  作品评论: { pendingCommentWrite: true, pendingWriteCount: 2 },
  商品评价: { appendState: { pendingCount: 2 } },
})) {
  test(`聚合${entry}待核对批次返回空列表，保留原进度并允许结束`, async () => {
    const h = harness({
      getStatus: async () => ({ status: 1 }),
      isTerminal: status => status.status === 1,
      getResults: async task => ({ items: [], next_cursor: task.cursor }),
      writeBatch: async () => assert.fail('空列表不可写表'),
      requestStop: async () => assert.fail('已确认结束的后台任务无需再次停止'),
    });
    const original = { taskId: 'old', baseId: 'base', targetTableId: 'table', cursor: 'last', writtenCount: 4, ...checkpoint };
    await h.bitable.bridge.setData('test', original);
    assert.equal(await h.task.resume(), true);
    assert.deepEqual(h.finished, []);
    assert.deepEqual(h.saved(), original);
    assert.match(h.errors[0]?.message, /未返回待核对的结果/);
    assert.equal(await h.errors[0].endPausedTask(), true);
    assert.equal(await h.task.resume(), false);
  });
}

test('聚合任务执行中暂未返回待核对批次时继续轮询，后续可恢复写入', async () => {
  let reads = 0;
  const h = harness({
    getStatus: async () => ({ status: 0 }),
    getResults: async () => ++reads === 1 ? { items: [] } : { items: [{ id: 'next' }], next_cursor: 'next' },
    writeBatch: async (_, task) => {
      h.calls.push(task.cursor);
      task.pendingWrite = false;
      delete task.pendingWriteCount;
    },
  });
  await h.bitable.bridge.setData('test', { taskId: 'old', baseId: 'base', cursor: 'last', writtenCount: 4,
    pendingWrite: true, pendingWriteCount: 1 });
  try {
    assert.equal(await h.task.resume(), true);
    assert.deepEqual(h.errors, []);
    assert.equal(h.saved().pendingWrite, true);
    await h.tick();
    assert.deepEqual(h.calls, ['last']);
    assert.equal(h.saved().cursor, 'next');
    assert.equal(h.saved().writtenCount, 5);
  } finally {
    h.task.stop();
  }
});

test('暂停任务结束前发现进度已被其他窗口换成新任务，保留新任务', async () => {
  const h = harness({ writeBatch: async () => { throw new Error('保存失败'); },
    requestStop: async () => assert.fail('不可停止其他窗口的新任务') });
  await h.task.start({ taskId: 'old', targetTableId: 'table' });
  const end = h.errors[0].endPausedTask;
  await h.bitable.bridge.setData('test', { taskId: 'new', baseId: 'base', targetTableId: 'other' });
  await assert.rejects(end(), /任务进度已变化/);
  assert.equal(h.saved().taskId, 'new');
});

const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const releaseSaveRetry = async h => {
  const retry = [...h.timers].find(([, timer]) => timer.delay === 1000);
  assert.ok(retry, '保存失败后应等待 1 秒，而不是立即暂停或继续写表');
  h.timers.delete(retry[0]);
  retry[1].fn();
  await flush();
};

for (const stage of ['before-write', 'after-write']) {
  for (const persisted of [false, true]) {
    test(`${stage}进度保存${persisted ? '已生效但响应报错' : '失败'}：等1秒重存同一快照，不重复写表`, async () => {
      let attempts = 0;
      const payloads = [], rows = [];
      const h = harness({ operationTimeoutMs: 180000,
        getResults: async task => ({ items: task.cursor ? [] : [{ id: 'one' }], next_cursor: '1', has_more: false }),
        writeBatch: async (items, task, controls) => {
          task.pendingWrite = true;
          task.pendingWriteCount = items.length;
          await controls.saveProgress();
          controls.assertActive();
          rows.push(...items.map(item => item.id));
          task.pendingWrite = false;
          delete task.pendingWriteCount;
        },
      });
      const save = h.bitable.bridge.setData;
      h.bitable.bridge.setData = async (key, value) => {
        if ((stage === 'before-write' && value.pendingWrite) || (stage === 'after-write' && value.cursor === '1')) {
          payloads.push(structuredClone(value));
          if (++attempts === 1) {
            if (persisted) await save(key, value);
            throw new Error('set data error, msg: set block entity error');
          }
        }
        return save(key, value);
      };
      try {
        const running = h.task.start({ taskId: 'original', targetTableId: 'table', selectedFieldKeys: ['id'] });
        await flush();
        assert.equal(attempts, 1);
        assert.deepEqual(rows, stage === 'before-write' ? [] : ['one']);
        assert.deepEqual(h.errors, []);
        // 外部对象变化不能改变已经开始保存的检查点。
        h.task.getActiveTask().selectedFieldKeys.push('later-field');
        await releaseSaveRetry(h);
        await running;
        assert.deepEqual(payloads[0], payloads[1]);
        assert.deepEqual(rows, ['one']);
        assert.equal(h.saved().cursor, '1');
        assert.equal(h.saved().writtenCount, 1);
        await h.tick();
        assert.deepEqual(h.finished, [1]);
        assert.deepEqual(h.saved(), {});
        assert.deepEqual(h.errors, []);
      } finally { h.task.stop(); }
    });
  }
}

for (const stage of ['before-write', 'after-write']) {
  test(`${stage}进度连续保存失败只尝试两次，外层不再补存，恢复原游标`, async () => {
    let attempts = 0, fail = true;
    const rows = new Map();
    const h = harness({ getResults: async task => ({ items: task.cursor ? [] : [{ id: 'one' }], next_cursor: '1', has_more: false }),
      writeBatch: async (items, task, controls) => {
        task.pendingWrite = true;
        task.pendingWriteCount = items.length;
        await controls.saveProgress();
        controls.assertActive();
        for (const item of items) rows.set(item.id, item);
        task.pendingWrite = false;
        delete task.pendingWriteCount;
      },
    });
    const save = h.bitable.bridge.setData;
    h.bitable.bridge.setData = async (key, value) => {
      if (fail && ((stage === 'before-write' && value.pendingWrite) || (stage === 'after-write' && value.cursor === '1'))) {
        attempts++;
        throw new Error('set data error, msg: set block entity error');
      }
      return save(key, value);
    };
    try {
      const running = h.task.start({ taskId: 'original', targetTableId: 'table', pendingWrite: false });
      await flush();
      await releaseSaveRetry(h);
      await running;
      assert.equal(attempts, 2);
      assert.equal(h.errors.length, 1);
      assert.equal(h.errors[0].message, '保存任务进度失败：set data error, msg: set block entity error。已暂停，已写入的数据会保留，请点击「恢复任务」继续。');
      assert.equal(h.errors[0].cause.message, 'set data error, msg: set block entity error');
      assert.equal(h.errors[0].stopPolling, true);
      assert.equal(h.task.getActiveTask(), null);
      assert.equal(h.saved().cursor, '');
      assert.equal(h.saved().writtenCount, 0);
      assert.equal(h.saved().pendingWrite, stage === 'after-write');
      assert.equal(h.timers.size, 0);
      fail = false;
      await h.task.resume();
      assert.deepEqual([...rows.keys()], ['one']);
      assert.equal(h.saved().writtenCount, 1);
      await h.tick();
      assert.deepEqual(h.finished, [1]);
    } finally { h.task.stop(); }
  });
}

for (const stage of ['before-write', 'after-write']) {
  test(`${stage}重试等待期间仍有在途保存保护，停止后不再补存旧任务或推进游标`, async () => {
    const h = harness({
      getResults: async task => ({ items: task.cursor ? [] : [{ id: 'one' }], next_cursor: '1', has_more: false }),
      writeBatch: async (items, task, controls) => {
        task.pendingWrite = true;
        await controls.saveProgress();
        h.calls.push('write');
      },
    });
    const save = h.bitable.bridge.setData;
    let attempts = 0;
    h.bitable.bridge.setData = async (key, value) => {
      if ((stage === 'before-write' && value.pendingWrite) || (stage === 'after-write' && value.cursor === '1')) {
        attempts++; throw new Error('set data error, msg: set block entity error');
      }
      return save(key, value);
    };
    const running = h.task.start({ taskId: 'original' });
    await flush();
    assert.equal(attempts, 1);
    h.task.stop();
    await assert.rejects(h.task.resume(), error => error.pendingMutation && error.requiresReopen);
    await releaseSaveRetry(h);
    await running;
    assert.equal(attempts, 1);
    assert.deepEqual(h.calls, stage === 'before-write' ? [] : ['write']);
    assert.deepEqual(h.errors, []);
    assert.equal(h.saved().cursor, '');
    h.bitable.bridge.setData = save;
    await h.task.start({ taskId: 'new' });
    assert.equal(h.saved().taskId, 'new');
    assert.equal(h.saved().writtenCount, 1);
    h.task.stop();
  });
}

test('保存已超时后原请求才报错，不启动延迟重试；晚响应前仍禁止恢复', async () => {
  const h = harness({ operationTimeoutMs: 180000 });
  const save = h.bitable.bridge.setData;
  let rejectSave, attempts = 0;
  h.bitable.bridge.setData = (key, value) => {
    if (++attempts === 1) return new Promise((_, reject) => { rejectSave = reject; });
    return save(key, value);
  };
  const running = h.task.start({ taskId: 'original' });
  await flush();
  const [id, timeout] = [...h.timers].find(([, timer]) => timer.delay === 180000);
  h.timers.delete(id); timeout.fn();
  await running;
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].requiresReopen, true);
  await assert.rejects(h.task.resume(), error => error.pendingMutation);
  rejectSave(new Error('set data error, msg: set block entity error'));
  await flush();
  assert.equal(attempts, 1);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.calls, []);
  h.task.stop();
});

test('重试等待期间达到原保存超时，不再发起第二次保存', async () => {
  const h = harness({ operationTimeoutMs: 180000 });
  let attempts = 0;
  h.bitable.bridge.setData = async () => { attempts++; throw new Error('set data error, msg: set block entity error'); };
  const running = h.task.start({ taskId: 'original' });
  await flush();
  const retry = [...h.timers].find(([, timer]) => timer.delay === 1000);
  assert.ok(retry);
  const [id, timeout] = [...h.timers].find(([, timer]) => timer.delay === 180000);
  h.timers.delete(id); timeout.fn();
  await running;
  assert.equal(h.errors[0].requiresReopen, true);
  await releaseSaveRetry(h);
  assert.equal(attempts, 1);
  assert.deepEqual(h.calls, []);
  assert.equal(h.timers.size, 0);
});

for (const [name, detail] of [
  ['权限错误', { response: { status: 403 } }],
  ['参数错误', { response: { status: 400 } }],
  ['鉴权错误', { code: 'INVALID_API_KEY' }],
  ['原保护要求暂停', { stopPolling: true }],
  ['原保护要求重开', { requiresReopen: true }],
  ['未知错误', null],
]) {
  test(`非临时保存错误不重试或外层补存：${name}`, async () => {
    const error = Object.assign(new Error(detail ? 'set data error, msg: set block entity error' : 'unknown SDK error'), detail);
    const h = harness({ getResults: async () => ({ items: [] }), getStatus: async () => ({ status: 0 }) });
    const save = h.bitable.bridge.setData;
    let attempts = 0;
    h.bitable.bridge.setData = async (key, value) => {
      if (++attempts > 1) throw error;
      return save(key, value);
    };
    await h.task.start({ taskId: 'original' });
    assert.equal(attempts, 2, '首次身份保存成功，轮询保存失败后不得外层再补存');
    assert.equal(h.errors.length, 1);
    if (detail?.stopPolling || detail?.requiresReopen) assert.equal(h.errors[0], error);
    else {
      assert.equal(h.errors[0].cause, error);
      assert.match(h.errors[0].message, /保存任务进度失败.*已暂停.*恢复任务/);
    }
    assert.equal(h.saved().taskId, 'original');
    assert.equal(h.timers.size, 0);
    h.task.stop();
  });
}

test('停止后仍写完结果，成功保存游标，排空后结束', async () => {
  const h = harness();
  await h.task.start({ taskId: 'task' });
  assert.deepEqual(h.calls, ['write']);
  assert.equal(h.saved().cursor, 'cursor-1');
  await h.tick();
  assert.deepEqual(h.finished, [1]);
});

test('恢复旧任务，无新增字段也能继续排空剩余结果', async () => {
  const h = harness();
  await h.bitable.bridge.setData('test', { taskId: 'old', baseId: 'base', cursor: '',
    writtenCount: 0 });
  await h.task.resume();
  assert.deepEqual(h.calls, ['write']);
  assert.equal(h.saved().cursor, 'cursor-1');
  await h.tick();
  assert.deepEqual(h.finished, [1]);
  assert.deepEqual(h.errors, []);
});

test('终态清理响应失败后，恢复读取再次失败仍保留待清理任务，恢复成功不重新请求后端', async () => {
  let statusReads = 0, clears = 0;
  const h = harness({ getStatus: async () => { statusReads++; return { status: 3 }; }, getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  h.bitable.bridge.setData = async (key, value) => {
    await save(key, value);
    if (key.endsWith(':finished') && ++clears === 1) throw new Error('清理已生效但响应失败');
  };
  try {
    await h.task.start({ taskId: 'old' });
    assert.equal(h.errors.length, 1);
    assert.deepEqual(h.saved(), {});
    const read = h.bitable.bridge.getData;
    h.bitable.bridge.getData = async () => { throw new Error('读取暂时失败'); };
    await assert.rejects(h.task.resume(), /读取暂时失败/);
    h.bitable.bridge.getData = read;
    assert.equal(await h.task.resume(), true);
    assert.equal(statusReads, 1);
    assert.equal(clears, 2);
    assert.deepEqual(h.finished, [0]);
    assert.equal(h.task.getActiveTask(), null);
  } finally { h.task.stop(); }
});

test('终态清理失败后恢复记录已被另一任务替换，不得用旧收尾状态清除新任务', async () => {
  let clears = 0; const reads = [];
  const h = harness({ getStatus: async task => { reads.push(task.taskId); return { status: task.taskId === 'old' ? 3 : 0 }; }, getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  h.bitable.bridge.setData = async (key, value) => {
    if (key.endsWith(':finished') && ++clears === 1) throw new Error('清理失败');
    return save(key, value);
  };
  try {
    await h.task.start({ taskId: 'old' });
    await save('test', { taskId: 'new', baseId: 'base', cursor: 'new-cursor', writtenCount: 5 });
    await h.task.resume();
    assert.equal(clears, 1);
    assert.deepEqual(reads, ['old', 'new']);
    assert.equal(h.task.getActiveTask().taskId, 'new');
    assert.equal(h.saved().cursor, 'new-cursor');
    assert.deepEqual(h.finished, []);
  } finally { h.task.stop(); }
});

for (const stage of ['getStatus', 'getResults']) {
  for (const auth of [{ code: 'INVALID_API_KEY' }, { response: { status: 401 } }, { response: { status: 403 } }]) {
    test(`${stage}鉴权失败${auth.code || auth.response.status}立即暂停并可恢复原任务`, async () => {
      let invalid = true;
      const authError = Object.assign(new Error('API Key 已失效'), auth);
      const h = harness({
        getStatus: async () => { if (stage === 'getStatus' && invalid) throw authError; return { status: 0 }; },
        getResults: async () => { if (stage === 'getResults' && invalid) throw authError; return { items: [] }; },
      });
      await h.bitable.bridge.setData('test', { taskId: 'old', baseId: 'base', cursor: 'saved-cursor', writtenCount: 20 });
      try {
        await h.task.resume();
        assert.equal(h.task.getActiveTask(), null);
        assert.equal(h.errors.length, 1);
        assert.equal(h.errors[0], authError);
        assert.notEqual(h.errors[0].requiresReopen, true);
        assert.equal(h.timers.size, 0, '鉴权失败不得继续安排自动轮询');
        assert.equal(h.saved().cursor, 'saved-cursor');
        assert.equal(h.saved().writtenCount, 20);
        assert.deepEqual(h.calls, []);
        invalid = false;
        await h.task.resume();
        assert.equal(h.task.getActiveTask().taskId, 'old');
        assert.equal(h.task.getActiveTask().cursor, 'saved-cursor');
      } finally { h.task.stop(); }
    });
  }
}

for (const stage of ['getData', 'getSelection', 'getStatus']) {
  test(`${stage}只读超时可同页恢复原任务，晚响应不写入或推进游标`, async () => {
    let release, blocked = true, writes = 0, thrown;
    const gate = new Promise(resolve => { release = resolve; });
    const status = { status: 0, processed: 1 };
    const result = { items: [{ id: 'one' }], next_cursor: 'cursor-1', has_more: false };
    const h = harness({ operationTimeoutMs: 180000,
      getStatus: async () => stage === 'getStatus' && blocked ? gate : status,
      getResults: async task => {
        assert.equal(task.cursor, 'saved-cursor');
        return result;
      },
      writeBatch: async () => { writes++; },
    });
    const saved = { taskId: 'old', baseId: 'base', cursor: 'saved-cursor', writtenCount: 7 };
    await h.bitable.bridge.setData('test', saved);
    const owner = stage === 'getData' ? h.bitable.bridge : stage === 'getSelection' ? h.bitable.base : null;
    const original = owner?.[stage];
    if (owner) owner[stage] = async () => blocked ? gate : original();
    const pending = h.task.resume().catch(error => { thrown = error; });
    for (let i = 0; i < 100; i++) await Promise.resolve();
    const timer = [...h.timers.values()].find(timer => timer.delay === 180000);
    assert.ok(timer);
    timer.fn(); await pending;
    const error = thrown || h.errors[0];
    assert.notEqual(error.requiresReopen, true);
    assert.equal(error.stopPolling, true);
    assert.match(error.message, /超时.*恢复任务/);
    assert.doesNotMatch(error.message, /关闭|重新(?:打开|进入)/);
    assert.equal(writes, 0);
    assert.deepEqual(h.saved(), saved);

    blocked = false;
    release(stage === 'getData' ? saved : stage === 'getSelection' ? { baseId: 'base' } : status);
    for (let i = 0; i < 30; i++) await Promise.resolve();
    assert.equal(writes, 0, '迟到的读取结果不得重新开始写入');
    assert.deepEqual(h.saved(), saved);
    await h.task.resume();
    assert.equal(h.task.getActiveTask().taskId, 'old');
    assert.equal(writes, 1);
    assert.equal(h.saved().cursor, 'cursor-1');
    assert.equal(h.saved().writtenCount, 8);
    h.task.stop();
  });
}

test('写表失败不推进游标', async () => {
  const h = harness({ writeBatch: async () => { throw new Error('write failed'); } });
  await h.task.start({ taskId: 'task' });
  assert.deepEqual(h.calls, []);
  assert.equal(h.saved().cursor, '');
  assert.deepEqual(h.finished, []);
});

test('SDK 写入报错后暂停，后续定时器不会重写，保留上一批写入进度', async (t) => {
  for (const operationTimeoutMs of [0, 180000]) {
    await t.test(`operationTimeoutMs=${operationTimeoutMs}`, async () => {
      const rows = [];
      const h = harness({ operationTimeoutMs,
        getResults: async task => task.cursor === 'cursor-1'
          ? { items: [{ id: 'two' }], next_cursor: 'cursor-2', has_more: false }
          : { items: [{ id: 'one' }], next_cursor: 'cursor-1', has_more: true },
        writeBatch: async items => {
          rows.push(items[0].id);
          // 模拟服务端写入成功，但 SDK 返回错误，不能安全重发。
          if (items[0].id === 'two') throw new Error('SDK response lost');
        },
      });
      await h.task.start({ taskId: 'task', targetTableId: 'table', writeMode: 'append' });
      // 实际执行失败后遗留的轮询，旧实现会再次写入 two。
      for (const [id, timer] of [...h.timers]) {
        h.timers.delete(id);
        await timer.fn();
      }
      assert.deepEqual(rows, ['one', 'two']);
      assert.equal(h.saved().cursor, 'cursor-1');
      assert.equal(h.saved().writtenCount, 1);
      assert.equal(h.saved().targetTableId, 'table');
      assert.equal(h.task.getActiveTask(), null);
      assert.equal(h.timers.size, 0);
      assert.deepEqual(h.finished, []);
      assert.equal(h.errors.length, 1);
      assert.match(h.errors[0].message, /SDK response lost.*已写入的数据会保留.*恢复任务/);
      assert.doesNotMatch(h.errors[0].message, /请核对表格/);
      assert.equal(h.errors[0].cause.message, 'SDK response lost');
    });
  }
});

test('读取结果失败仍可重试，成功后只写入一次', async () => {
  let reads = 0;
  const h = harness({ getResults: async task => {
    if (++reads === 1) throw new Error('read network failed');
    return { items: task.cursor ? [] : [{ id: 'one' }], next_cursor: 'cursor-1', has_more: false };
  } });
  await h.task.start({ taskId: 'task' });
  assert.deepEqual(h.calls, []);
  await h.tick();
  await h.tick();
  assert.deepEqual(h.calls, ['write']);
  assert.deepEqual(h.finished, [1]);
  assert.deepEqual(h.errors, []);
});

test('结果读取超时自动从保存游标补查，迟到的读取结果不写表', async () => {
  let releaseRead;
  const cursors = [], rows = [];
  const h = harness({
    operationTimeoutMs: 180000,
    getResults: async task => {
      cursors.push(task.cursor);
      if (cursors.length === 1) return new Promise(resolve => { releaseRead = resolve; });
      return { items: task.cursor === 'stored' ? [{ id: 'one' }] : [], next_cursor: 'cursor-1' };
    },
    writeBatch: async items => rows.push(...items.map(item => item.id)),
  });
  try {
    await h.bitable.bridge.setData('test', { taskId: 'task', baseId: 'base', targetTableId: 'table', cursor: 'stored' });
    const running = h.task.resume();
    await flush();
    const [, timeout] = [...h.timers].find(([, timer]) => timer.delay === 180000);
    timeout.fn();
    await running;
    assert.deepEqual(h.errors, []);
    assert.equal(h.saved().cursor, 'stored');
    await h.tick();
    releaseRead({ items: [{ id: 'late' }], next_cursor: 'late-cursor' });
    await h.tick();
    assert.deepEqual(cursors, ['stored', 'stored', 'cursor-1']);
    assert.deepEqual(rows, ['one']);
    assert.deepEqual(h.finished, [1]);
    assert.deepEqual(h.saved(), {});
  } finally { h.task.stop(); }
});

test('结果读取持续超时达到原无进度时限，保留任务和游标后暂停', async t => {
  let now = Date.now(), reads = 0;
  t.mock.method(Date, 'now', () => now);
  const h = harness({
    operationTimeoutMs: 180000,
    getResults: async () => { reads++; return new Promise(() => {}); },
  });
  const expireRead = async run => {
    await flush();
    const [, timeout] = [...h.timers].find(([, timer]) => timer.delay === 180000);
    timeout.fn();
    await run;
  };
  try {
    const first = h.task.start({ taskId: 'task', targetTableId: 'table', cursor: 'stored' });
    await expireRead(first);
    assert.deepEqual(h.errors, []);
    now += 10 * 60 * 1000;
    await expireRead(h.tick());
    assert.equal(reads, 2);
    assert.match(h.errors[0]?.message, /读取获取结果超时/);
    assert.equal(h.saved().taskId, 'task');
    assert.equal(h.saved().cursor, 'stored');
    assert.deepEqual(h.calls, []);
    assert.equal(h.timers.size, 0);
  } finally { h.task.stop(); }
});

test('结果读取暂时查不到任务时，原表还在就自动继续原任务', async () => {
  let reads = 0, tableChecks = 0;
  const h = harness({
    requestStop: async () => assert.fail('不应停止后台任务'),
    getResults: async task => ++reads === 1
      ? { sta: -1, msg: '任务不存在' }
      : { items: task.cursor ? [] : [{ id: 'one' }], next_cursor: 'cursor-1' },
  });
  h.bitable.base.isTableExist = async id => { assert.equal(id, 'table'); tableChecks++; return true; };
  try {
    await h.task.start({ taskId: 'task', targetTableId: 'table' });
    assert.equal(tableChecks, 1);
    assert.equal(h.saved().taskId, 'task');
    assert.deepEqual(h.calls, []);
    await h.tick();
    await h.tick();
    assert.deepEqual(h.calls, ['write']);
    assert.deepEqual(h.finished, [1]);
    assert.deepEqual(h.errors, []);
  } finally { h.task.stop(); }
});

test('写表 Promise 不返回也能超时，不推进游标、不自动重新写入', async () => {
  const h = harness({ operationTimeoutMs: 180000, writeBatch: async () => new Promise(() => {}) });
  const running = h.task.start({ taskId: 'task' });
  for (let i = 0; i < 100; i++) await Promise.resolve();
  const timer = [...h.timers.values()].find(t => t.delay >= 60000);
  assert.ok(timer, '必须有独立超时计时器');
  timer.fn(); await running;
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0].message, /写入.*超时/);
  assert.equal(h.errors[0].requiresReopen, true);
  assert.equal(h.saved().cursor, '');
  assert.equal(h.task.getActiveTask(), null);
  assert.deepEqual(h.calls, []);
});

test('旧任务无新增控制参数也能完成', async () => {
  const h = harness();
  await h.task.start({ taskId: 'old' }); await h.tick();
  assert.deepEqual(h.calls, ['write']); assert.deepEqual(h.finished, [1]);
});

test('超时后的旧写入恢复执行时无法再发起写入或保存进度', async () => {
  let release, writes = 0;
  const h = harness({ operationTimeoutMs: 180000,
    writeBatch: async (_, task, controls) => {
      await new Promise(resolve => { release = resolve; });
      controls.assertActive();
      writes++;
      await controls.saveProgress();
    } });
  const running = h.task.start({ taskId: 'task' });
  for (let i = 0; i < 100; i++) await Promise.resolve();
  [...h.timers.values()].find(t => t.delay >= 60000).fn();
  await running;
  release();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(writes, 0);
  assert.equal(h.saved().cursor, '');
});

test('新表 ID 在写入开始前持久化，失败后恢复同一张表', async () => {
  const h = harness({ writeBatch: async (_, task, controls) => {
    task.targetTableId = 'new-table';
    await controls.saveProgress();
    assert.equal(h.saved().targetTableId, 'new-table');
    throw new Error('field setup failed');
  } });
  await h.task.start({ taskId: 'task' });
  assert.equal(h.saved().targetTableId, 'new-table');
  assert.equal(h.saved().cursor, '');
  assert.deepEqual(h.calls, []);
});

test('当前批写入并保存后直接读取下一批', async () => {
  let release;
  const events = [];
  const h = harness({
    getResults: async task => {
      events.push(`read:${task.cursor || 'start'}`);
      return task.cursor === '2' ? { items: [], has_more: false }
        : { items: [{ id: task.cursor ? 'two' : 'one' }], next_cursor: task.cursor ? '2' : '1', has_more: true };
    },
    writeBatch: async items => {
      if (items[0].id === 'one') await new Promise(resolve => { release = resolve; });
      events.push(`write:${items[0].id}`);
    },
  });
  const running = h.task.start({ taskId: 'task' });
  for (let i = 0; i < 30; i++) await Promise.resolve();
  assert.deepEqual(events, ['read:start']);
  release(); await running;
  assert.deepEqual(events, ['read:start', 'write:one', 'read:1', 'write:two', 'read:2']);
  assert.equal(h.saved().cursor, '2');
  assert.equal(h.saved().writtenCount, 2);
  await h.tick();
  assert.deepEqual(h.finished, [2]);
});

test('本轮写完后后台又落库在途页，最终全部写入后才结束', async () => {
  let reads = 0;
  const h = harness({ getResults: async () => {
    reads++;
    return reads <= 2 ? { items: [{ id: reads }], next_cursor: `cursor-${reads}`, has_more: false }
      : { items: [], next_cursor: '', has_more: false };
  } });
  await h.task.start({ taskId: 'task' });
  assert.deepEqual(h.finished, []);
  await h.tick(); assert.deepEqual(h.finished, []);
  await h.tick(); assert.deepEqual(h.finished, [2]);
  assert.deepEqual(h.calls, ['write', 'write']);
});

for (const blocked of ['getData', 'getSelection']) {
  test(`停止使等待中的 ${blocked} 恢复失效，晚返回不写入；之后仍可主动恢复`, async () => {
    const h = harness({ operationTimeoutMs: 180000 });
    const saved = { taskId: 'old', baseId: 'base', cursor: '', writtenCount: 0 };
    await h.bitable.bridge.setData('test', saved);
    const owner = blocked === 'getData' ? h.bitable.bridge : h.bitable.base;
    const original = owner[blocked]; let release, restores = 0;
    owner[blocked] = () => new Promise(resolve => { release = resolve; });
    const pending = h.task.resume(() => { restores++; });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    h.task.stop();
    release(blocked === 'getData' ? saved : { baseId: 'base' });
    assert.equal(await pending, false);
    assert.equal(restores, 0);
    assert.deepEqual(h.calls, []);
    assert.equal(h.task.getActiveTask(), null);
    assert.deepEqual(h.saved(), saved);
    assert.equal(h.timers.size, 0);
    owner[blocked] = original;
    assert.equal(await h.task.resume(), true);
    assert.deepEqual(h.calls, ['write']);
  });
}

test('停止使等待当前表格的启动失效，不保存或执行旧任务', async () => {
  const h = harness(); let release;
  h.bitable.base.getSelection = () => new Promise(resolve => { release = resolve; });
  const pending = h.task.start({ taskId: 'old' });
  h.task.stop(); release({ baseId: 'base' }); await pending;
  assert.deepEqual(h.calls, []);
  assert.equal(h.saved(), null);
  assert.equal(h.task.getActiveTask(), null);
  assert.equal(h.timers.size, 0);
});

test('旧恢复回调晚返回不能轮询或结束后来启动的新任务', async () => {
  const h = harness(); let release;
  await h.bitable.bridge.setData('test', { taskId: 'old', baseId: 'base' });
  const pending = h.task.resume(() => new Promise(resolve => { release = resolve; }));
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await h.task.start({ taskId: 'new' });
  const snapshot = structuredClone(h.saved());
  release();
  assert.equal(await pending, false);
  assert.deepEqual(h.saved(), snapshot);
  assert.equal(h.task.getActiveTask().taskId, 'new');
  assert.deepEqual(h.finished, []);
});

test('停止后等待中的恢复读取报错，不再通知旧页面或重启任务', async () => {
  const h = harness(); let reject;
  h.bitable.bridge.getData = () => new Promise((_, fail) => { reject = fail; });
  const pending = h.task.resume(); h.task.stop(); reject(new Error('late SDK error'));
  assert.equal(await pending, false);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.errors, []);
  assert.equal(h.task.getActiveTask(), null);
});


test('仅保存新任务不执行写入，页面停止后仍可恢复并写完', async () => {
  const h = harness();
  h.task.stop();
  await h.task.saveForResume({ taskId: 'late-task', targetTableId: 'table', pendingCommentWrite: false });
  assert.equal(h.saved().taskId, 'late-task');
  assert.equal(h.saved().baseId, 'base');
  assert.equal(h.saved().cursor, '');
  assert.equal(h.task.getActiveTask(), null);
  assert.deepEqual(h.calls, []);
  assert.equal(h.timers.size, 0);
  await h.task.resume(); await h.tick();
  assert.deepEqual(h.calls, ['write']);
  assert.deepEqual(h.finished, [1]);
});

test('排空后清理超时进入异常保护，晚返回不能再通知完成', async () => {
  const h = harness({ operationTimeoutMs: 180000 });
  await h.task.start({ taskId: 'task' });
  const setData = h.bitable.bridge.setData;
  let release;
  h.bitable.bridge.setData = async (key, value) => {
    if (key.endsWith(':finished')) await new Promise(resolve => { release = resolve; });
    return setData(key, value);
  };
  const clearing = h.tick();
  for (let i = 0; i < 40; i++) await Promise.resolve();
  assert.ok(release);
  [...h.timers.values()].find(timer => timer.delay === 180000).fn();
  await clearing;
  assert.deepEqual(h.finished, []);
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].requiresReopen, true);
  assert.match(h.errors[0].message, /清除任务进度超时/);
  assert.equal(h.task.getActiveTask(), null);
  assert.equal(h.saved().cursor, 'cursor-1');
  release();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.deepEqual(h.finished, []);
  assert.equal(h.errors.length, 1);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.calls, ['write']);
});

test('清理明确失败保持可恢复，重试清理不再写入已写入结果', async () => {
  const h = harness(); await h.task.start({ taskId: 'task' });
  const setData = h.bitable.bridge.setData;
  h.bitable.bridge.setData = async (key, value) => {
    if (!value.taskId) throw new Error('clear failed');
    return setData(key, value);
  };
  await h.tick();
  assert.deepEqual(h.finished, []);
  assert.equal(h.errors.length, 1);
  assert.equal(h.task.getActiveTask(), null);
  assert.equal(h.timers.size, 0);
  h.bitable.bridge.setData = setData;
  await h.task.resume();
  assert.deepEqual(h.calls, ['write']);
  assert.deepEqual(h.finished, [1]);
  assert.deepEqual(h.saved(), {});
});


for (const timeOut of [false, true]) {
  test(`清理${timeOut ? '超时后' : '等待期间'}切换实例，旧清理结束前不能恢复或保存新任务`, async () => {
    const h = harness({ operationTimeoutMs: 180000 });
    await h.task.start({ taskId: 'old' });
    const setData = h.bitable.bridge.setData; let release;
    h.bitable.bridge.setData = async (key, task) => {
      if (key.endsWith(':finished')) await new Promise(resolve => { release = resolve; });
      return setData(key, task);
    };
    const clearing = h.tick();
    for (let i = 0; i < 40; i++) await Promise.resolve();
    assert.ok(release);
    if (timeOut) {
      [...h.timers.values()].find(timer => timer.delay === 180000).fn();
      await clearing;
    }
    h.task.stop();
    let reads = 0; const errors = [];
    const next = h.create({ storageKey: 'test', getStatus: async () => { reads++; return { status: 0 }; },
      getResults: async () => ({ items: [] }), writeBatch: async () => assert.fail('不能写入'),
      onError: error => errors.push(error),
    });
    await assert.rejects(next.resume(), error => error.requiresReopen && error.pendingClear);
    await assert.rejects(next.saveForResume({ taskId: 'new' }), error => error.requiresReopen);
    await next.start({ taskId: 'new' });
    assert.equal(errors.length, 1);
    assert.equal(errors[0].requiresReopen, true);
    assert.equal(reads, 0);
    assert.equal(h.saved().taskId, 'old');
    release(); await clearing;
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await next.start({ taskId: 'new' });
    assert.equal(h.saved().taskId, 'new');
    assert.equal(reads, 1);
    next.stop();
  });
}

test('重进时原提交仍在等待，随后超时也要先查回执，保留原设置且不自动重发', async () => {
  const sent = Promise.withResolvers(), response = Promise.withResolvers();
  const queried = [];
  const options = {
    storageKey: 'test',
    lookupSubmission: async params => { queried.push(params); return { submission_state: 'rejected' }; },
    resubmit: () => assert.fail('重进不能自动重发'),
  };
  const h = harness(options);
  const submitting = h.task.submit(params => {
    sent.resolve(params);
    return response.promise;
  }, null, false, { targetTableId: 'original' }, { keyword: 'A' }, 'settings-A');
  const original = await sent.promise;
  h.task.stop();
  const next = h.create(options);
  const restoring = next.resume();
  response.reject(new Error('timeout'));
  await submitting;
  await assert.rejects(restoring, error => error.startUnknown &&
    error.startSnapshot.targetTableId === 'original' && error.startSettings === 'settings-A');
  assert.deepEqual(queried, [original]);
  assert.deepEqual(h.errors, []);
});

test('提交成功身份在页面卸载后仍保存，新页面等待后恢复同一任务', async () => {
  const h = harness(); let release;
  const submitting = h.task.submit(() => new Promise(resolve => { release = resolve; }));
  h.task.stop();
  let writes = 0;
  const next = h.create({ storageKey: 'test', getStatus: async () => ({ status: 0 }),
    getResults: async task => ({ items: task.cursor ? [] : [{ id: 'one' }], next_cursor: '1' }),
    writeBatch: async () => { writes++; },
  });
  const restoring = next.resume();
  release({ taskId: 'created', pendingWrite: false });
  await submitting; await restoring;
  assert.equal(h.saved().taskId, 'created');
  assert.equal(writes, 1);
  assert.deepEqual(h.calls, []);
  next.stop();
});

for (const waitFor of ['任务创建', '当前表格']) {
  test(`首次保存等待${waitFor}时已有新任务，保留原游标并可恢复`, async () => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const reads = [];
    const h = harness({
      getStatus: async task => { reads.push([task.taskId, task.cursor]); return { status: 0 }; },
      getResults: async () => ({ items: [] }),
      requestStop: async () => assert.fail('不得取消任一后台任务'),
      writeBatch: async () => assert.fail('本次没有待写结果'),
    });
    const wait = async () => { entered.resolve(); await release.promise; };
    if (waitFor === '当前表格') {
      h.bitable.base.getSelection = async () => { await wait(); return { baseId: 'base' }; };
    }
    const submit = h.task.submit(async () => {
      if (waitFor === '任务创建') await wait();
      return { taskId: 'original', targetTableId: 'original-table' };
    });
    await entered.promise;
    await h.bitable.bridge.setData('test', { baseId: 'base', taskId: 'newer', targetTableId: 'other', cursor: 'keep' });
    release.resolve();
    await submit;
    assert.equal(h.saved().taskId, 'newer');
    assert.equal(h.saved().cursor, 'keep');
    assert.deepEqual(reads, []);
    assert.match(h.errors[0].message, /恢复任务/);
    assert.equal(h.errors[0].endPausedTask, undefined);
    assert.equal(await h.task.resume(), true);
    assert.deepEqual(reads, [['newer', 'keep']]);
    h.task.stop();
  });
}

test('首次保存仍可替换已完成的历史任务', async () => {
  const h = harness({ getStatus: async () => ({ status: 0 }), getResults: async () => ({ items: [] }) });
  await h.bitable.bridge.setData('test', { baseId: 'base', taskId: 'finished', targetTableId: 'old-table' });
  await h.bitable.bridge.setData('test:progress:base:finished:0:finished', { finished: true });
  await h.task.submit(async () => ({ taskId: 'original', targetTableId: 'original-table' }));
  assert.equal(h.saved().taskId, 'original');
  assert.equal(h.task.getActiveTask().targetTableId, 'original-table');
  assert.deepEqual(h.errors, []);
  h.task.stop();
});

test('提交成功但保存失败：新实例补存原任务，不重新创建', async () => {
  const h = harness(); const save = h.bitable.bridge.setData; let creates = 0;
  h.bitable.bridge.setData = async () => { throw new Error('save failed'); };
  await h.task.submit(async () => { creates++; return { taskId: 'created', targetTableId: 'table', pendingWrite: false }; });
  assert.equal(h.errors.length, 1);
  h.bitable.bridge.setData = save;
  const next = h.create({ storageKey: 'test', getStatus: async () => ({ status: 0 }),
    getResults: async () => ({ items: [] }), writeBatch: async () => {},
  });
  await next.resume();
  assert.equal(h.saved().taskId, 'created');
  assert.equal(h.saved().targetTableId, 'table');
  assert.equal(creates, 1); next.stop();
});

test('首次保存失败可结束已创建任务，结束标记保存成功才退出恢复', async () => {
  let creates = 0, status = 0, stops = 0;
  const stopStarted = Promise.withResolvers(), stopReply = Promise.withResolvers();
  const h = harness({
    getStatus: async task => { assert.equal(task.taskId, 'created'); return { status }; },
    requestStop: async task => {
      assert.equal(task.taskId, 'created');
      stops++;
      stopStarted.resolve();
      return stopReply.promise;
    },
  });
  const save = h.bitable.bridge.setData;
  let rejectMarker = true;
  h.bitable.bridge.setData = async (key, value) => {
    if (key === 'test' || rejectMarker) throw new Error('save failed');
    return save(key, value);
  };
  await h.task.submit(async () => { creates++; return { taskId: 'created', targetTableId: 'table' }; });
  const end = h.errors[0].endPausedTask;
  assert.equal(typeof end, 'function');
  const retryError = await h.task.resume().catch(error => error);
  assert.match(retryError.message, /save failed/);
  assert.equal(typeof retryError.endPausedTask, 'function');
  const ending = end();
  await stopStarted.promise;
  await assert.rejects(h.task.resume(), /正在结束原任务/);
  stopReply.resolve({ status: 0 });
  await assert.rejects(ending, /正在停止/);
  assert.equal(stops, 1);
  status = 3;
  await assert.rejects(end(), /save failed/);
  rejectMarker = false;
  await end();
  assert.equal(await h.task.resume(), false);
  assert.equal(creates, 1);
  assert.deepEqual(h.calls, []);
});

test('首次保存失败后已有新任务，旧结束入口不停止它，重进从新任务的游标恢复', async () => {
  const h = harness({ requestStop: async () => assert.fail('不得停止任务') });
  const save = h.bitable.bridge.setData;
  h.bitable.bridge.setData = async () => { throw new Error('save failed'); };
  await h.task.submit(async () => ({ taskId: 'created', targetTableId: 'table' }));
  await save('test', { baseId: 'base', taskId: 'newer', targetTableId: 'other', cursor: 'keep' });
  const end = h.errors[0].endPausedTask;
  assert.equal(typeof end, 'function');
  await assert.rejects(end(), /任务进度已变化/);
  h.bitable.bridge.setData = save;
  const resumed = [];
  const next = h.create({ storageKey: 'test',
    getStatus: async task => { resumed.push([task.taskId, task.cursor]); return { status: 0 }; },
    getResults: async () => ({ items: [] }), writeBatch: async () => assert.fail('不得补写旧任务') });
  assert.equal(await next.resume(), true);
  assert.deepEqual(resumed, [['newer', 'keep']]);
  assert.equal(h.saved().cursor, 'keep');
  await assert.rejects(end(), /任务进度已变化/);
  next.stop();
});

test('旧页面SDK写入尚未返回，新实例不能恢复重复写入', async () => {
  let release;
  const h = harness({ writeBatch: () => new Promise(resolve => { release = resolve; }) });
  const running = h.task.start({ taskId: 'task' });
  for (let i = 0; i < 30; i++) await Promise.resolve();
  h.task.stop();
  const next = h.create({ storageKey: 'test', getStatus: async () => ({ status: 0 }),
    getResults: async () => ({ items: [] }), writeBatch: async () => assert.fail('旧写入未结束'),
  });
  await assert.rejects(next.resume(), error => error.requiresReopen);
  release(); await running;
  assert.equal(await next.resume(), true); next.stop();
});

test('旧页面提交明确失败，新页面不会误进入不存在任务的恢复状态', async () => {
  const h = harness(); let reject;
  const pending = h.task.submit(() => new Promise((_, fail) => { reject = fail; }));
  h.task.stop();
  const next = h.create({ storageKey: 'test', getStatus: async () => assert.fail('未创建任务'),
    getResults: async () => ({ items: [] }), writeBatch: async () => {} });
  const restoring = next.resume(); reject(new Error('创建失败'));
  await pending; assert.equal(await restoring, false);
  await next.submit(async () => ({taskId: ''}));
  assert.equal(await next.resume(), false);
});

test('新实例进入时提交正在保存身份，等待保存后自动恢复', async () => {
  const h = harness(); const save = h.bitable.bridge.setData; let release;
  h.bitable.bridge.setData = async (key, task) => { await new Promise(resolve => {release = resolve}); return save(key,task); };
  const pending = h.task.submit(async () => ({taskId:'created'}));
  for(let i=0;i<20;i++) await Promise.resolve();
  h.task.stop();
  h.bitable.bridge.setData = save;
  const next=h.create({storageKey:'test',getStatus:async()=>({status:0}),getResults:async()=>({items:[]}),writeBatch:async()=>{}});
  const restoring=next.resume();release();await pending;assert.equal(await restoring,true);
  assert.equal(h.saved().taskId,'created');next.stop();
});

for (const lateSaveSucceeded of [true, false]) {
  test(`首次保存超时后最终${lateSaveSucceeded ? '成功' : '失败'}，同一会话重进恢复原任务`, async () => {
    const h = harness({ operationTimeoutMs: 180000 });
    const save = h.bitable.bridge.setData;
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let creates = 0, initialSaves = 0;
    h.bitable.bridge.setData = async (key, value) => {
      if (key !== 'test' || ++initialSaves > 1) return save(key, value);
      entered.resolve();
      await release.promise;
      if (!lateSaveSucceeded) throw new Error('迟到的首次保存失败');
      return save(key, value);
    };
    const submit = h.task.submit(async () => { creates++; return { taskId: 'original', targetTableId: 'table' }; });
    await entered.promise;
    [...h.timers.values()].find(timer => timer.delay === 180000).fn();
    await submit;
    const statuses = [];
    const next = h.create({ storageKey: 'test', operationTimeoutMs: 180000,
      getStatus: async task => { statuses.push([task.taskId, task.cursor]); return { status: 0 }; },
      getResults: async () => ({ items: [] }), writeBatch: async () => assert.fail('本次没有待写结果') });
    await assert.rejects(next.resume(), error => error.requiresReopen && /保存写入进度超时/.test(error.message));
    assert.equal(initialSaves, 1);
    assert.deepEqual(statuses, []);
    release.resolve();
    await new Promise(setImmediate);
    if (lateSaveSucceeded) {
      await save('test:progress:base:original:0', { ...h.saved(), cursor: 'confirmed-cursor' });
    }
    assert.equal(await next.resume(), true);
    assert.deepEqual(statuses, [['original', lateSaveSucceeded ? 'confirmed-cursor' : '']]);
    assert.equal(initialSaves, lateSaveSucceeded ? 1 : 2);
    assert.equal(creates, 1);
    next.stop();
  });
}

test('首次保存超时且迟到失败后，补存等表格时保留并恢复其他窗口的新任务', async () => {
  const resumed = [];
  const h = harness({ operationTimeoutMs: 180000,
    getStatus: async task => { resumed.push([task.taskId, task.cursor]); return { status: 0 }; },
    getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  const writeStarted = Promise.withResolvers(), writeReply = Promise.withResolvers();
  h.bitable.bridge.setData = async () => { writeStarted.resolve(); await writeReply.promise; throw new Error('迟到的保存失败'); };
  const submit = h.task.submit(async () => ({ taskId: 'original' }));
  await writeStarted.promise;
  [...h.timers.values()].find(timer => timer.delay === 180000).fn();
  await submit;
  writeReply.resolve();
  await new Promise(setImmediate);
  const readingBase = Promise.withResolvers(), baseReply = Promise.withResolvers();
  h.bitable.base.getSelection = () => { readingBase.resolve(); return baseReply.promise; };
  h.bitable.bridge.setData = save;
  const retry = h.task.resume();
  await readingBase.promise;
  await save('test', { baseId: 'base', taskId: 'newer', targetTableId: 'other', cursor: 'keep' });
  baseReply.resolve({ baseId: 'base' });
  assert.equal(await retry, true);
  assert.deepEqual(resumed, [['newer', 'keep']]);
  assert.equal(h.saved().taskId, 'newer');
  assert.equal(h.saved().cursor, 'keep');
  h.task.stop();
});

test('首次保存等待自动重试的 1 秒期间已有新任务，不再发布旧任务', async () => {
  const resumed = [];
  const h = harness({ getStatus: async task => { resumed.push([task.taskId, task.cursor]); return { status: 0 }; },
    getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  let initialWrites = 0;
  h.bitable.bridge.setData = async (key, value) => {
    if (key === 'test' && ++initialWrites === 1) throw new Error('set data error, msg: set block entity error');
    return save(key, value);
  };
  const submit = h.task.submit(async () => ({ taskId: 'original' }));
  await new Promise(setImmediate);
  await save('test', { baseId: 'base', taskId: 'newer', targetTableId: 'other', cursor: 'keep' });
  await h.tick();
  await submit;
  assert.equal(initialWrites, 1);
  assert.deepEqual(resumed, []);
  assert.match(h.errors[0].message, /恢复任务/);
  assert.equal(await h.task.resume(), true);
  assert.deepEqual(resumed, [['newer', 'keep']]);
  assert.equal(h.saved().cursor, 'keep');
  h.task.stop();
});

test('首次保存已生效但返回临时错误，自动恢复原进度且不重复保存', async () => {
  const resumed = [];
  const h = harness({ getStatus: async task => { resumed.push([task.taskId, task.cursor]); return { status: 0 }; },
    getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  let initialWrites = 0;
  h.bitable.bridge.setData = async (key, value) => {
    await save(key, value);
    if (key === 'test' && ++initialWrites === 1) throw new Error('set data error, msg: set block entity error');
  };
  const submit = h.task.submit(async () => ({ taskId: 'original', targetTableId: 'table' }));
  await new Promise(setImmediate);
  await save('test:progress:base:original:0', { ...h.saved(), cursor: 'keep' });
  await h.tick();
  await submit;
  assert.equal(initialWrites, 1);
  assert.deepEqual(resumed, [['original', 'keep']]);
  assert.deepEqual(h.errors, []);
  h.task.stop();
});

test('补存检查发现原记录已完成时，仍可保存新任务并继续原配置', async () => {
  const h = harness({ getStatus: async () => ({ status: 0 }), getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  await save('test', { baseId: 'base', taskId: 'finished', targetTableId: 'old-table' });
  await save('test:progress:base:finished:0:finished', { finished: true });
  h.bitable.bridge.setData = async () => { throw new Error('首次保存失败'); };
  await h.task.submit(async () => ({ taskId: 'original', targetTableId: 'original-table' }));
  h.bitable.bridge.setData = save;
  assert.equal(await h.task.resume(), true);
  assert.equal(h.saved().taskId, 'original');
  assert.equal(h.saved().targetTableId, 'original-table');
  h.task.stop();
});

test('补存核对旧记录的结束标记时收到新任务，继续使用新任务的检查点', async () => {
  const resumed = [];
  const h = harness({ getStatus: async task => { resumed.push([task.taskId, task.cursor]); return { status: 0 }; },
    getResults: async () => ({ items: [] }) });
  const save = h.bitable.bridge.setData;
  const read = h.bitable.bridge.getData;
  const previousMarker = 'test:progress:base:finished:0:finished';
  await save('test', { baseId: 'base', taskId: 'finished', targetTableId: 'old-table' });
  await save(previousMarker, { finished: true });
  h.bitable.bridge.setData = async () => { throw new Error('首次保存失败'); };
  await h.task.submit(async () => ({ taskId: 'original', targetTableId: 'original-table' }));
  h.bitable.bridge.setData = save;
  const markerRead = Promise.withResolvers(), markerReply = Promise.withResolvers();
  h.bitable.bridge.getData = async key => {
    if (key === previousMarker) {
      markerRead.resolve();
      await markerReply.promise;
    }
    return read(key);
  };
  const retry = h.task.resume();
  await markerRead.promise;
  await save('test', { baseId: 'base', taskId: 'newer', targetTableId: 'other', cursor: 'keep' });
  markerReply.resolve();
  assert.equal(await retry, true);
  assert.deepEqual(resumed, [['newer', 'keep']]);
  assert.equal(h.saved().cursor, 'keep');
  h.task.stop();
});

test('创建后只读表格信息超时：保留身份并允许补存，晚返回不覆盖新进度', async () => {
  const h=harness({operationTimeoutMs:180000});let release;
  h.bitable.base.getSelection=()=>new Promise(resolve=>{release=resolve});
  const pending=h.task.submit(async()=>({taskId:'created',pendingWrite:false}));
  for(let i=0;i<30;i++)await Promise.resolve();
  [...h.timers.values()].find(timer=>timer.delay===180000).fn();await pending;
  assert.equal(h.errors.length,1);assert.equal(!!h.errors[0].requiresReopen,false);
  assert.equal(h.saved(),null);
  h.bitable.base.getSelection=async()=>({baseId:'base'});
  const next=h.create({storageKey:'test',getStatus:async()=>({status:0}),getResults:async()=>({items:[]}),writeBatch:async()=>{}});
  assert.equal(await next.resume(),true);assert.equal(h.saved().taskId,'created');
  release({baseId:'old'});for(let i=0;i<20;i++)await Promise.resolve();
  assert.equal(h.saved().baseId,'base');next.stop();
});

test('停止后各批实际结果总数持续扣减，统计缺失不影响排空也不沿用旧总数', async () => {
  const progress = [];
  const h = harness({
    getResults: async task => {
      const cursor=Number(task.cursor||0);
      return cursor >= 3 ? {items:[],has_more:false}
        : {items:[{id:cursor}],next_cursor:String(cursor+1),has_more:true,...(cursor<2?{count:3}:{count:null})};
    },
    onWriting: (items, task) => progress.push([task.resultCount,task.writtenCount]),
  });
  await h.task.start({taskId:'task',resultCount:999});
  assert.deepEqual(progress,[[3,0],[3,1],[undefined,2]]);
  assert.equal(h.saved().writtenCount,3);
  assert.equal(h.saved().cursor,'3');
  await h.tick();
  assert.deepEqual(h.finished,[3]);
  assert.deepEqual(h.errors,[]);
});

for (const count of [2, null, undefined]) {
  test(`停止后连续轮询保留已确认总数，结果统计为 ${count} 时再更新或降级`, async () => {
    let release;
    const progress = [], writing = [];
    const h = harness({
      getResults: async task => {
        if (!task.cursor) return {items:[{id:'one'}],count:2,next_cursor:'1',has_more:false};
        if (task.cursor === '2') return {items:[],count:2,has_more:false};
        await new Promise(resolve => { release=resolve; });
        return {items:[{id:'two'}],count,next_cursor:'2',has_more:false};
      },
      onProgress: (_,task) => progress.push([task.resultCount,task.writtenCount]),
      onWriting: (_,task) => writing.push(task.resultCount),
    });
    await h.task.start({taskId:'task'});
    assert.deepEqual(progress.at(-1),[2,1]);
    const polling=h.tick();
    for(let i=0;i<30&&!release;i++) await Promise.resolve();
    assert.equal(typeof release,'function');
    assert.deepEqual(progress.at(-1),[2,1], '等待新结果期间不能清空已确认总数');
    release(); await polling;
    assert.equal(writing[1], count === 2 ? 2 : undefined);
    assert.equal(h.saved().cursor,'2');
    assert.equal(h.saved().writtenCount,2);
    await h.tick();
    assert.deepEqual(h.finished,[2]);
    assert.deepEqual(h.errors,[]);
  });
}

test('恢复已停止任务保留已确认总数，只写剩余批次', async () => {
  const progress = [], rows = [];
  const h = harness({
    getResults: async task => task.cursor === '101'
      ? {items:[],count:101,has_more:false}
      : {items:[{id:'remaining'}],count:101,next_cursor:'101',has_more:false},
    onProgress: (_,task) => progress.push(task.resultCount),
    writeBatch: async items => rows.push(...items.map(item=>item.id)),
  });
  await h.bitable.bridge.setData('test', {taskId:'old',baseId:'base',cursor:'100',writtenCount:100,
    latestStatus:{status:3},resultCount:101});
  await h.task.resume();
  assert.equal(progress[0],101);
  assert.deepEqual(rows,['remaining']);
  await h.tick();
  assert.deepEqual(h.finished,[101]);
});

test('旧恢复信息未确认停止时，不使用残留的结果总数', async () => {
  const progress=[];
  const h=harness({onProgress:(_,task)=>progress.push(task.resultCount)});
  await h.bitable.bridge.setData('test',{taskId:'old',baseId:'base',cursor:'',writtenCount:0,resultCount:999});
  await h.task.resume();
  assert.equal(progress[0],undefined);
  await h.tick();
  assert.deepEqual(h.finished,[1]);
});

test('终态作者失败名单只用于结果展示，恢复快照保留状态和游标', async () => {
  const failed_items = [{ url: 'author-2', reason: '作者主页不可访问' }];
  const invalid_items = [{ url: 'bad', reason: '未能从输入识别作者' }];
  let result;
  const h = harness({
    getStatus: async () => ({ status: 3, failed: 1, failed_items, invalid_items }),
    onFinish: (status, task) => { result = { status, writtenCount: task.writtenCount }; },
  });
  await h.task.start({ taskId: 'profile' });
  assert.deepEqual(h.saved().latestStatus, { status: 3, failed: 1 });
  assert.equal(h.saved().cursor, 'cursor-1');
  h.task.stop();
  await h.task.resume();
  assert.deepEqual(result, { status: { status: 3, failed: 1, failed_items, invalid_items }, writtenCount: 1 });
  assert.deepEqual(h.calls, ['write']);
});

test('原有输出表已删除时只结束本轮任务，同一任务 ID 的下一轮续跑仍可恢复', async () => {
  let writes = 0;
  const h = harness({
    requestStop: async () => assert.fail('终态不得发停止请求'),
    writeBatch: async () => {
      writes++;
      throw new Error('table not found error');
    },
  });
  h.bitable.base.isTableExist = async id => { assert.equal(id, 'deleted'); return false; };
  await h.task.start({ taskId: 'original', targetTableId: 'deleted', formData: { radio: 2 } });
  assert.equal(h.task.getActiveTask(), null);
  assert.equal(h.saved().taskId, 'original');
  assert.equal(await h.errors[0].endMissingTarget(), true);
  assert.equal(h.saved().taskId, 'original');
  assert.equal(writes, 1);
  assert.equal(h.timers.size, 0);

  const restored = [];
  const reopened = h.create({
    storageKey: 'test',
    getStatus: async task => { restored.push(task.retryGeneration); return { status: 0 }; },
    getResults: async () => ({ items: [] }),
  });
  try {
    assert.equal(await reopened.resume(), false);
    assert.deepEqual(restored, []);
    await h.bitable.bridge.setData('test', { ...h.saved(), retryGeneration: 1 });
    assert.equal(await reopened.resume(), true);
    assert.deepEqual(restored, [1]);
  } finally { reopened.stop(); }
});

for (const stage of ['运行状态', '终态', '结果列表', '在途写入']) {
  test(`另一窗口结束旧任务后，迟到的${stage}不会修改新任务进度`, async () => {
    let entered, release, writes = 0;
    const pending = new Promise(resolve => { release = resolve; });
    const waiting = new Promise(resolve => { entered = resolve; });
    const wait = value => { entered(); return pending.then(() => value); };
    const old = { taskId: 'old', baseId: 'base', targetTableId: 'target', cursor: 'old-cursor' };
    const next = { ...old, taskId: 'new', cursor: 'new-cursor' };
    const items = { items: [{ id: 'old-row' }], next_cursor: 'old-next' };
    const h = harness({
      getStatus: async () => stage === '运行状态' || stage === '终态'
        ? wait({ status: stage === '终态' ? 3 : 0 }) : { status: 0 },
      getResults: async () => stage === '结果列表' ? wait(items)
        : stage === '在途写入' ? items : { items: [] },
      writeBatch: async () => { writes++; if (stage === '在途写入') await wait(); },
    });
    await h.bitable.bridge.setData('test', old);
    const running = h.task.resume();
    try {
      await waiting;
      await h.bitable.bridge.setData('test:ended:base:target:old:0', true);
      await h.bitable.bridge.setData('test', next);
      release();
      await running;
      assert.deepEqual(h.saved(), next);
      assert.equal(writes, stage === '在途写入' ? 1 : 0);
      assert.deepEqual(h.finished, []);
      assert.equal(h.task.getActiveTask(), null);
      assert.equal(h.timers.size, 0);
      assert.match(h.errors[0]?.message, /其他窗口.*结束/);
    } finally { release(); h.task.stop(); }
  });
}


for (const operation of ['保存', '清理']) {
  test(`旧任务已发出的进度${operation}晚于新任务生效，新任务仍从原游标恢复`, async () => {
    const source = fs.readFileSync(new URL('../src/composables/useIncrementalTask.js', import.meta.url), 'utf8')
      .replace(/^import .*;\n/gm, '').replace('export const useIncrementalTask', 'const useIncrementalTask');
    const load = new Function('bitable', 'shallowRef', 'triggerRef', 'setBridgeData', 'setTimeout', 'clearTimeout',
      `${source}; return useIncrementalTask;`);
    const shared = new Map([['task', { taskId: 'old', baseId: 'base', targetTableId: 'old-table', cursor: 'old-cursor' }]]);
    let entered, release;
    const started = new Promise(resolve => { entered = resolve; });
    const reply = new Promise(resolve => { release = resolve; });
    const queries = [];
    const make = old => {
      const setData = async (key, value) => {
        if (old) { entered(); await reply; }
        shared.set(key, structuredClone(value));
        return true;
      };
      const bitable = {
        base: { getSelection: async () => ({ baseId: 'base' }) },
        bridge: { getData: async key => structuredClone(shared.get(key)), setData },
      };
      return load(bitable, value => ({ value }), () => {}, setData, () => 1, () => {})({
        storageKey: 'task',
        getStatus: async task => { queries.push([task.taskId, task.cursor]); return { status: old && operation === '清理' ? 1 : 0 }; },
        getResults: async () => ({ items: [] }),
        writeBatch: async () => assert.fail('用例不应写表'),
      });
    };
    const old = make(true), next = make(false), reopened = make(false);
    const running = old.resume();
    try {
      await started;
      await next.start({ taskId: 'new', targetTableId: 'new-table', cursor: 'new-cursor' });
      release();
      await running;
      assert.equal(await reopened.resume(), true);
      assert.deepEqual(queries.at(-1), ['new', 'new-cursor']);
    } finally {
      release();
      old.stop(); next.stop(); reopened.stop();
    }
  });
}

for (const beforeWrite of [false, true]) {
  test(`同一任务已在另一窗口完成，迟到的${beforeWrite ? '写入前检查点' : '轮询进度'}不会引发重复写入`, async () => {
    const source = fs.readFileSync(new URL('../src/composables/useIncrementalTask.js', import.meta.url), 'utf8')
      .replace(/^import .*;\n/gm, '').replace('export const useIncrementalTask', 'const useIncrementalTask');
    const load = new Function('bitable', 'shallowRef', 'triggerRef', 'setBridgeData', 'setTimeout', 'clearTimeout',
      `${source}; return useIncrementalTask;`);
    const saved = { taskId: 'same', baseId: 'base', targetTableId: 'table', cursor: 'previous' };
    const shared = new Map([['task', saved]]);
    const waiting = Promise.withResolvers();
    const delayed = Promise.withResolvers();
    const writes = [], errors = [], finished = [];
    let reopenQueries = 0;
    const make = role => {
      let tick;
      const setData = async (key, value) => {
        const snapshot = structuredClone(value);
        if (role === 'old' && value.taskId) {
          waiting.resolve();
          await delayed.promise;
        }
        shared.set(key, snapshot);
      };
      const bitable = {
        base: { getSelection: async () => ({ baseId: 'base' }) },
        bridge: { getData: async key => structuredClone(shared.get(key)), setData },
      };
      const task = load(bitable, value => ({ value }), () => {}, setData,
        callback => (tick = callback), () => {})({
        storageKey: 'task',
        getStatus: async () => {
          if (role === 'reopen') reopenQueries++;
          return { status: role === 'old' ? 0 : 1 };
        },
        getResults: async task => (role !== 'old' || beforeWrite) && task.cursor === 'previous'
          ? { items: ['row'], next_cursor: 'last' } : { items: [] },
        writeBatch: async (items, task, controls) => {
          await controls.saveProgress();
          writes.push(...items);
        },
        onFinish: () => finished.push(role),
        onError: error => errors.push(error),
      });
      return { task, tick: () => tick() };
    };
    const old = make('old'), current = make('current'), reopened = make('reopen');
    const pending = old.task.resume();
    try {
      await waiting.promise;
      await current.task.resume();
      await current.tick();
      assert.deepEqual(finished, ['current']);
      assert.deepEqual(writes, ['row']);
      assert.equal([...shared].filter(([key, value]) => key !== 'task' && value.taskId).length, 0,
        '完成后应清理本轮的滚动进度快照');
      delayed.resolve();
      await pending;
      assert.deepEqual(writes, ['row']);
      assert.equal(await reopened.task.resume(), false);
      assert.equal(reopenQueries, 0);
      assert.deepEqual(writes, ['row']);
      if (beforeWrite) assert.match(errors[0]?.message, /其他窗口.*结束/);
    } finally {
      delayed.resolve();
      old.task.stop(); current.task.stop(); reopened.task.stop();
      await pending;
    }
  });
}

test('超限的手动输入和历史同 ID 基线分块保存，重进仍恢复原值', async () => {
  const h = harness({ getResults: async () => ({ items: [] }), getStatus: async () => ({ status: 0 }) });
  const original = {
    taskId: 'large-task', targetTableId: 'table',
    sourceSnapshot: { manualUrls: Array.from({ length: 2800 }, (_, i) => `https://example.test/商品/${i}/"`).join('\n') },
    appendState: { pendingCount: 20, knownRecordIds: Array.from({ length: 20000 }, (_, i) => `rec${String(i).padStart(14, '0')}`) },
  };
  const save = h.bitable.bridge.setData;
  let maxBytes = 0;
  const initialParts = [];
  h.bitable.bridge.setData = async (key, value) => {
    const size = Buffer.byteLength(JSON.stringify(value));
    if (size > 102400) { maxBytes = size; return false; }
    maxBytes = Math.max(maxBytes, size);
    if (key.startsWith('test:part:') && typeof value.data === 'string') initialParts.push(key);
    await save(key, value);
    return true;
  };
  const options = {
    storageKey: 'test', getStatus: async () => ({ status: 0 }), getResults: async () => ({ items: [] }),
  };
  try {
    await h.task.start(original);
    assert.deepEqual(h.errors, []);
    const published = await h.bitable.bridge.getData('test');
    const progress = await h.bitable.bridge.getData('test:progress:base:large-task:0');
    assert.deepEqual(progress.checkpointParts.sourceSnapshot, published.checkpointParts.sourceSnapshot);
    assert.ok(initialParts.length > 1);
    h.task.stop();
    const next = h.create(options);
    try {
      assert.equal(await next.resume(task => {
        assert.deepEqual(task.sourceSnapshot, original.sourceSnapshot);
        assert.deepEqual(task.appendState, original.appendState);
      }), true);
      assert.ok(maxBytes <= 80 * 1024);
    } finally { next.stop(); }
  } finally { h.task.stop(); }
});

test('写前分块中途失败时保留原游标，恢复后只写入一次', async () => {
  let writes = 0;
  const historicalIds = Array.from({ length: 20000 }, (_, i) => `rec${String(i).padStart(14, '0')}`);
  const h = harness({
    getResults: async task => task.cursor ? { items: [] } : { items: [{ id: 'one' }], next_cursor: 'next' },
    writeBatch: async (_, task, { saveProgress }) => {
      task.pendingWrite = true;
      task.appendState = { pendingCount: 1, knownRecordIds: historicalIds };
      await saveProgress();
      writes++;
      task.pendingWrite = false;
      delete task.appendState;
    },
  });
  const save = h.bitable.bridge.setData;
  let fail = true;
  let stagedKey;
  h.bitable.bridge.setData = async (key, value) => {
    if (key.includes(':part:') && typeof value.data === 'string' && fail) {
      if (stagedKey) return false;
      stagedKey = key;
    }
    return save(key, value);
  };
  await h.task.start({ taskId: 'task', targetTableId: 'table' });
  assert.equal(writes, 0);
  assert.equal(h.saved().cursor, '');
  assert.equal(h.saved().appendState, undefined);
  assert.deepEqual(await h.bitable.bridge.getData(stagedKey), {});
  assert.match(h.errors[0]?.message, /飞书未保存任务进度/);
  fail = false;
  try {
    assert.equal(await h.task.resume(), true);
    assert.equal(writes, 1);
    assert.equal(h.saved().cursor, 'next');
    assert.equal(h.saved().checkpointParts, undefined);
  } finally { h.task.stop(); }
});

test('保存写前进度返回 false 时暂停，不能继续新增或覆盖上一份游标', async () => {
  let writes = 0;
  const h = harness({
    writeBatch: async (_, task, { saveProgress }) => {
      task.pendingWrite = true;
      await saveProgress();
      writes++;
    },
  });
  const save = h.bitable.bridge.setData;
  h.bitable.bridge.setData = async (key, value) => {
    if (key.includes(':progress:') && value.pendingWrite) return false;
    return save(key, value);
  };
  await h.task.start({ taskId: 'task', targetTableId: 'table' });
  assert.equal(writes, 0);
  assert.equal(h.saved().cursor, '');
  assert.match(h.errors[0]?.message, /保存任务进度失败.*飞书未保存任务进度/);
});


test('短剧详情大结果分块后跨实例恢复原始单集，不重新取数', async () => {
  const h = harness({ getResults: async () => ({ items: [] }), getStatus: async () => ({ status: 0 }) });
  const resultSnapshot = { items: Array.from({ length: 1800 }, (_, index) => ({ video_id: String(900000 + index), title: '单集标题'.repeat(15) })) };
  try {
    await h.task.saveForResume({ taskId: 'large-detail', resultSnapshot });
    assert.deepEqual(h.errors, []);
    const saved = await h.bitable.bridge.getData('test');
    assert.ok(saved.checkpointParts.resultSnapshot.count > 1);
    assert.equal(saved.resultSnapshot.items, undefined);
    h.task.stop();
    const next = h.create({ storageKey: 'test', getStatus: async () => ({ status: 0 }), getResults: async () => ({ items: [] }) });
    try {
      let restored;
      assert.equal(await next.resume(task => { restored = task.resultSnapshot; }), true);
      assert.deepEqual(restored, resultSnapshot);
    } finally { next.stop(); }
  } finally { h.task.stop(); }
});

async function pausedForSwitch(options = {}) {
  const status = { status: 1 };
  const h = harness({
    getStatus: async () => status,
    isTerminal: data => [1, 2, 3].includes(data.status),
    getResults: async task => {
      if (task.taskId === 'old') throw Object.assign(new Error('读取失败'), { stopPolling: true });
      return { items: [] };
    },
    ...options,
  });
  await h.task.start({ taskId: 'old', targetTableId: 'table-A', cursor: 'old-cursor', writtenCount: 12 });
  assert.equal(h.task.getActiveTask(), null);
  assert.equal(h.errors.length, 1);
  return { ...h, status };
}

test('切换任务只在新任务受理后标记旧任务结束，拒绝受理时仍可恢复旧进度', async () => {
  const h = await pausedForSwitch();
  const original = structuredClone(h.saved());
  const marker = 'test:progress:base:old:0:finished';
  await assert.rejects(h.task.submit(async () => { throw new Error('积分不足'); }, undefined, true), /积分不足/);
  assert.deepEqual(h.saved(), original);
  assert.equal(await h.bitable.bridge.getData(marker), null);
  let restored;
  await h.task.submit(async () => {
    assert.deepEqual(h.saved(), original);
    assert.equal(await h.bitable.bridge.getData(marker), null);
    return { taskId: 'new', targetTableId: 'table-B' };
  }, task => { restored = task; }, true);
  assert.equal(restored.taskId, 'new');
  assert.equal(restored.targetTableId, 'table-B');
  assert.equal(restored.writtenCount, 0);
  assert.equal(restored.cursor, '');
  assert.equal((await h.bitable.bridge.getData(marker)).finished, true);
});

test('未确认停止时禁止再采集，停止请求仅针对原任务', async () => {
  const stopped = [];
  const h = await pausedForSwitch({ requestStop: async task => {
    stopped.push(task.taskId);
    return { status: 0, cancel_requested: true };
  } });
  h.status.status = 0;
  await assert.rejects(h.task.submit(() => assert.fail('不应重复启动'), undefined, true), /无法确认任务状态/);
  assert.deepEqual(stopped, ['old']);
  assert.equal(h.saved().taskId, 'old');
});

test('其他窗口接管恢复入口后，不停止新任务，不覆盖其快照', async () => {
  const h = await pausedForSwitch({ requestStop: async () => assert.fail('不应停止其他窗口任务') });
  const other = { baseId: 'base', taskId: 'other', targetTableId: 'table-A' };
  await h.bitable.bridge.setData('test', other);
  await assert.rejects(h.task.submit(() => assert.fail('不应提交'), undefined, true), /进度已变化/);
  assert.deepEqual(h.saved(), other);
});

test('停止回执仍在处理中，重新查询确认已停止后才按新任务执行', async () => {
  let state = 1;
  const calls = [];
  const h = await pausedForSwitch({
    getStatus: async task => {
      calls.push(['query', task.taskId]);
      return { status: state, task_id: task.taskId };
    },
    requestStop: async task => {
      calls.push(['stop', task.taskId]);
      state = 3;
      return { status: 0, cancel_requested: true };
    },
  });
  calls.length = 0;
  state = 0;
  await h.task.submit(async () => {
    calls.push(['create', 'new']);
    return { taskId: 'new', targetTableId: 'table-B' };
  }, undefined, true);
  assert.deepEqual(calls, [['query', 'old'], ['stop', 'old'], ['query', 'old'], ['create', 'new'], ['query', 'new']]);
});

test('恢复新任务时补存切换标记，无须再次创建任务', async () => {
  const h = await pausedForSwitch();
  const save = h.bitable.bridge.setData;
  let calls = 0, reject = true;
  h.bitable.bridge.setData = async (key, value) => {
    if (reject && key.endsWith('old:0:finished')) return false;
    return save(key, value);
  };
  await h.task.submit(async () => {
    calls++;
    return { taskId: 'new', targetTableId: 'table-B' };
  }, undefined, true);
  assert.equal(h.saved().taskId, 'old');
  assert.equal(h.errors.at(-1).taskCreated, true);
  reject = false;
  let restored;
  assert.equal(await h.task.resume(task => { restored = task; }), true);
  assert.equal(restored.taskId, 'new');
  assert.equal(calls, 1);
});

test('启动回执丢失后，重新查询只取原编号，恢复提交时的表格和字段', async () => {
  const snapshot = { targetTableId: 'first', selectedFieldKeys: ['title'], formData: { keyword: '原输入' } };
  let submitted, calls = 0;
  const h = harness({
    lookupSubmission: async params => {
      assert.deepEqual(params, submitted);
      if (++calls === 1) return { submission_state: 'pending' };
      return { submission_state: 'accepted', task_id: 'original' };
    },
  });
  await h.task.submit(async params => {
    submitted = params;
    throw new Error('timeout');
  }, undefined, false, snapshot);
  assert.match(submitted.submission_id, /^[a-f0-9]{32}$/);
  assert.equal(h.errors.at(-1).startUnknown, true);
  snapshot.formData.keyword = '新输入';
  snapshot.targetTableId = 'edited';
  await assert.rejects(h.task.resume(), error => error.startUnknown);
  let restored;
  assert.equal(await h.task.resume(task => { restored = task; }), true);
  assert.equal(restored.taskId, 'original');
  assert.equal(restored.targetTableId, 'first');
  assert.equal(restored.formData.keyword, '原输入');
  assert.equal(snapshot.formData.keyword, '新输入');
  assert.deepEqual(h.calls, ['write']);
  assert.equal(calls, 2);
});

test('启动结果未知时开始新任务，关联原请求，拒绝后仍可查原请求', async () => {
  const snapshot = { targetTableId: 'first' };
  const h = harness({ lookupSubmission: async () => ({ submission_state: 'unknown' }) });
  let prior;
  await h.task.submit(async params => { prior = params; throw new Error('timeout'); }, undefined, false, snapshot);
  await assert.rejects(h.task.submit(async params => {
    assert.equal(params.replaces_submission_id, prior.submission_id);
    throw Object.assign(new Error('积分不足'), { apiStatus: -1 });
  }, undefined, true, snapshot), /积分不足/);
  await assert.rejects(h.task.resume(), error => error.startUnknown);
  let next;
  await h.task.submit(async params => {
    next = params;
    return { taskId: 'fresh', targetTableId: 'second', receiptAccepted: true };
  }, undefined, true, { targetTableId: 'second' });
  assert.equal(next.replaces_submission_id, prior.submission_id);
  assert.equal(next.submission_client, prior.submission_client);
  assert.notEqual(next.submission_id, prior.submission_id);
  assert.deepEqual(h.calls, ['write']);
});

test('支持回执的任务切换交由服务端处理，不提前调用停止，按任务编号和重试轮次校验', async () => {
  const h = harness({
    lookupSubmission: async () => assert.fail('不应查询'),
    requestStop: async () => assert.fail('不应提前停止'),
    getResults: async task => {
      if (task.taskId === 'old') throw Object.assign(new Error('暂停'), { stopPolling: true });
      return { items: [] };
    },
  });
  let old, next;
  await h.task.submit(async params => {
    old = params;
    return { taskId: 'old', receiptAccepted: true, retryGeneration: 2 };
  }, undefined, false, {});
  await h.task.submit(async params => {
    next = params;
    return { taskId: 'new', receiptAccepted: true };
  }, undefined, true, {});
  assert.equal(next.replaces_task_id, 'old');
  assert.equal(next.replaces_generation, 2);
  assert.equal(next.replaces_submission_id, old.submission_id);
  assert.equal(next.submission_client, old.submission_client);
});

test('后台已替换原任务时，旧窗口不再取数据或写入', async () => {
  const h = harness({
    getStatus: async () => ({ status: 3, superseded: true }),
    lookupSubmission: async () => assert.fail('不应查询'),
    getResults: async () => assert.fail('不能读取旧结果'),
  });
  await h.task.submit(async () => ({ taskId: 'old', receiptAccepted: true }), undefined, false, {});
  assert.deepEqual(h.calls, []);
  assert.equal(h.errors.at(-1).taskEnded, true);
});

test('连续两次未收到启动结果，第三次切换保留未决请求与最早暂停的任务', async () => {
  const h = harness({
    lookupSubmission: async () => assert.fail('不应查询'),
    getResults: async task => {
      if (task.taskId === 'old') throw Object.assign(new Error('暂停'), { stopPolling: true });
      return { items: [] };
    },
  });
  const requests = [];
  await h.task.submit(async params => {
    requests.push(params);
    return { taskId: 'old', receiptAccepted: true };
  }, undefined, false, {});
  for (let n = 0; n < 2; n++) {
    await h.task.submit(async params => { requests.push(params); throw new Error('timeout'); }, undefined, true, {});
    assert.equal(h.saved().taskId, 'old');
  }
  await h.task.submit(async params => {
    requests.push(params);
    return { taskId: 'last', receiptAccepted: true };
  }, undefined, true, {});
  assert.deepEqual(requests[3].replaces_pending_ids, [requests[2].submission_id, requests[1].submission_id]);
  assert.equal(requests[3].replaces_task_id, 'old');
  assert.equal(requests[3].replaces_submission_id, requests[0].submission_id);
});

test('同源双窗口同时恢复，后取得写入锁的窗口复核游标，不重写首批数据', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'locks', original);
    else delete navigator.locks;
  });
  let queue = Promise.resolve();
  const queued = Promise.withResolvers(), writing = Promise.withResolvers(), finish = Promise.withResolvers();
  let locks = 0;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (key, run) => {
      assert.equal(key, 'test:writer:base');
      if (++locks === 3) queued.resolve();
      queue = queue.then(run);
      return queue;
    },
  } });
  let writes = 0;
  const options = {
    storageKey: 'test', lookupSubmission: async () => assert.fail('不应查询'),
    getStatus: async () => ({ status: 0 }),
    getResults: async () => ({ items: [{ id: 1 }], next_cursor: 'one', has_more: false }),
    writeBatch: async () => { writes++; writing.resolve(); await finish.promise; },
  };
  const h = harness(options);
  const secondErrors = [];
  const secondWindow = harness({ ...options, onError: error => secondErrors.push(error) });
  secondWindow.bitable.bridge = h.bitable.bridge;
  const other = secondWindow.task;
  const first = h.task.submit(async () => ({ taskId: 'shared', receiptAccepted: true }), undefined, false, {});
  await writing.promise;
  const second = other.resume();
  await queued.promise;
  assert.equal(writes, 1);
  finish.resolve();
  await Promise.all([first, second]);
  assert.equal(writes, 1);
  assert.equal(secondErrors[0]?.taskEnded, true);
  assert.equal(h.saved().cursor, 'one');
  h.task.stop();
  other.stop();
});

test('仅用户确认切换后，在飞书进度持续不可读时独立提交、写入、完成，保留原进度', async () => {
  const h = harness({ lookupSubmission: async () => assert.fail('正常提交不查回执') });
  let posts = 0;
  h.bitable.bridge.getData = async () => { throw new Error('bridge down'); };
  h.bitable.bridge.setData = async () => assert.fail('不能改动无法确认归属的旧指针');
  await assert.rejects(h.task.resume(), /bridge down/);
  await h.task.submit(async params => {
    posts++;
    assert.equal(params.replaces_submission_id, undefined);
    assert.equal(params.submission_base, 'base');
    return { taskId: 'separate', receiptAccepted: true };
  }, undefined, true, {});
  assert.equal(posts, 1);
  assert.deepEqual(h.calls, ['write']);
  await h.tick();
  assert.deepEqual(h.finished, [1]);
  assert.deepEqual(h.errors, []);
});

test('独立提交响应丢失后仍按标识找回，拒绝受理不会清除原任务', async () => {
  let offline = true;
  const h = harness({
    lookupSubmission: async () => ({ submission_state: 'accepted', task_id: 'new' }),
    getResults: async () => ({ items: [] }),
  });
  const read = h.bitable.bridge.getData;
  await h.bitable.bridge.setData('test', { taskId: 'untouched', baseId: 'base' });
  h.bitable.bridge.getData = async k => { if (offline) throw new Error('不可读'); return read(k); };
  await assert.rejects(h.task.resume(), /不可读/);
  await assert.rejects(h.task.submit(async () => { throw Object.assign(new Error('拒绝'), { apiStatus: -1 }); }, undefined, true, {}), /拒绝/);
  assert.equal(h.saved().taskId, 'untouched');
  await h.task.submit(async () => { throw new Error('timeout'); }, undefined, true, {});
  assert.equal(h.errors.at(-1).startUnknown, true);
  await h.task.resume();
  assert.deepEqual(h.finished, [0]);
  offline = false;
  assert.equal(h.saved().taskId, 'untouched');
});

test('已在另一窗口完成的同一任务结束本页轮询，不传递暂停快照', async () => {
  const errors = [];
  const h = harness({ lookupSubmission: async () => assert.fail(), onError: (...args) => errors.push(args) });
  await h.task.submit(async () => ({ taskId: 'old', receiptAccepted: true }), undefined, false, {});
  await h.bitable.bridge.setData('test:progress:base:old:0:finished', { finished: true });
  await h.tick();
  assert.equal(h.task.getActiveTask(), null);
  assert.equal(errors[0][0].completedElsewhere, true);
  assert.equal(errors[0][1], undefined);
  assert.deepEqual(h.calls, ['write']);
});

test('读取恢复后出现其他窗口任务，开始新任务不绕过原进度保护', async () => {
  const h = harness({ lookupSubmission: async () => assert.fail() });
  const original = h.bitable.bridge.getData;
  h.bitable.bridge.getData = async () => { throw new Error('暂不可读'); };
  await assert.rejects(h.task.resume(), /暂不可读/);
  h.bitable.bridge.getData = original;
  await h.bitable.bridge.setData('test', { baseId: 'base', taskId: 'another-tab', pendingWrite: true });
  await assert.rejects(h.task.submit(() => assert.fail('不应提交'), undefined, true, {}), /任务进度已变化/);
  assert.equal(h.saved().taskId, 'another-tab');
});

for (const completed of [true, false]) {
  test('另一页已写终态批次，等待页只复核一次且不重复取数，完成标记' + (completed ? '已到' : '未到'), async () => {
    const h = harness({ lookupSubmission: async () => assert.fail(), getStatus: async () => ({ status: 3 }) });
    await h.task.submit(async () => ({ taskId: 'same', receiptAccepted: true }), undefined, false, {});
    const key = 'test:progress:base:same:0';
    await h.bitable.bridge.setData(key, { ...h.saved(), cursor: 'other', writtenCount: 2 });
    await h.tick();
    assert.equal(h.errors.length, 0);
    if (completed) await h.bitable.bridge.setData(key + ':finished', { finished: true });
    await h.tick();
    assert.equal(h.task.getActiveTask(), null);
    assert.equal(h.errors.length, 1);
    assert.equal(completed ? h.errors[0].completedElsewhere : h.errors[0].taskEnded, true);
    assert.deepEqual(h.calls, ['write']);
  });
}

test('独立任务仅使用当前页面进度，重新进入同一功能可继续，结束后恢复飞书存储', async () => {
  const options = { storageKey: 'test', lookupSubmission: async () => assert.fail(), getStatus: async () => ({ status: 1 }),
    getResults: async () => ({ items: [] }) };
  const h = harness(options);
  const original = h.bitable.bridge.getData;
  h.bitable.bridge.getData = async () => { throw new Error('无法读取'); };
  await assert.rejects(h.task.resume(), /无法读取/);
  await h.task.submit(async () => ({ taskId: 'new', receiptAccepted: true }), undefined, true, {});
  h.task.stop();
  const finished = [];
  const reopened = h.create({ ...options, onFinish: (_, task) => finished.push(task.taskId) });
  assert.equal(await reopened.resume(), true);
  assert.deepEqual(finished, ['new']);
  h.bitable.bridge.getData = original;
  assert.equal(await reopened.resume(), false);
});

test('独立启动超时后查到拒绝，恢复使用原有飞书进度', async () => {
  const h = harness({ lookupSubmission: async () => ({ submission_state: 'rejected', reason: '未受理' }) });
  const read = h.bitable.bridge.getData;
  await h.bitable.bridge.setData('test', { taskId: 'host', baseId: 'base' });
  h.bitable.bridge.getData = async () => { throw new Error('不可读'); };
  await assert.rejects(h.task.resume(), /不可读/);
  await h.task.submit(async () => { throw new Error('timeout'); }, undefined, true, {});
  await assert.rejects(h.task.resume(), /未受理/);
  h.bitable.bridge.getData = read;
  await h.task.resume();
  assert.equal(h.task.getActiveTask().taskId, 'host');
  h.task.stop();
});

test('明确已被接替的进度不再阻止启动，新提交不再引用旧任务', async () => {
  const h = harness({
    lookupSubmission: async () => assert.fail('不应查回执'),
    getStatus: async task => task.taskId === 'old'
      ? { status: 3, superseded: true } : { status: 3 },
    getResults: async task => { assert.equal(task.taskId, 'new'); return { items: [] }; },
  });
  await h.task.submit(async () => ({ taskId: 'old', receiptAccepted: true }), undefined, false, {});
  assert.equal(await h.task.resume(), false);
  assert.equal(h.errors.at(-1).completedElsewhere, true);
  let request;
  await h.task.submit(async params => {
    request = params;
    return { taskId: 'new', receiptAccepted: true };
  }, undefined, true, {});
  assert.ok(request);
  assert.equal(request.replaces_task_id, undefined);
  assert.equal(request.replaces_submission_id, undefined);
  assert.deepEqual(h.finished, [0]);
});

test('接替通知迟到时保留其他窗口的任务、原任务的未确认写入和新轮次', async () => {
  for (const change of [{ taskId: 'new' }, { pendingWrite: true }, { appendState: { pendingCount: 2 } }, { retryGeneration: 1 }]) {
    const h = harness({
      lookupSubmission: async () => assert.fail('不应查回执'),
      getStatus: async task => {
        await h.bitable.bridge.setData('test', { ...task, ...change });
        return { status: 3, superseded: true };
      },
    });
    await h.task.submit(async () => ({ taskId: 'old', receiptAccepted: true }), undefined, false, {});
    assert.equal(await h.bitable.bridge.getData('test:progress:base:old:0:finished'), null);
    assert.equal(h.saved().taskId, change.taskId || 'old');
    assert.deepEqual(h.calls, []);
  }
});

test('连续丢失启动响应，重开后沿拒绝回执找回最近受理的任务与原输出配置', async () => {
  for (const accepted of [0, 1]) {
    const ids = [], queried = [], writes = [];
    const lookupSubmission = async identity => {
      const i = ids.indexOf(identity.submission_id);
      queried.push(i);
      return i === accepted ? { submission_state: 'accepted', task_id: 'accepted-' + i }
        : { submission_state: 'rejected', reason: '积分不足' };
    };
    const h = harness({ lookupSubmission });
    for (let i = 0; i < 3; i++) {
      await h.task.submit(async params => {
        ids.push(params.submission_id);
        throw new Error('504');
      }, undefined, i > 0, { targetTableId: 'table-' + i, selectedFieldKeys: ['field-' + i] });
    }
    h.task.stop();
    const reopened = h.create({
      storageKey: 'test', lookupSubmission, getStatus: async () => ({ status: 1 }),
      getResults: async task => ({ items: task.cursor ? [] : [{ id: 'one' }], next_cursor: '1', has_more: false }),
      writeBatch: async (_, task) => writes.push([task.taskId, task.targetTableId, task.selectedFieldKeys]),
    });
    await reopened.resume();
    assert.deepEqual(queried, accepted ? [2, 1] : [2, 1, 0]);
    assert.deepEqual(writes, [['accepted-' + accepted, 'table-' + accepted, ['field-' + accepted]]]);
    assert.equal(await reopened.resume(), false);
  }
});

test('中间回执未确认时不越过它，下一次查询从未决位置继续', async () => {
  const ids = [], seen = [];
  const h = harness({
    lookupSubmission: async ({ submission_id }) => {
      const n = ids.indexOf(submission_id);
      seen.push(n);
      if (n === 2) return { submission_state: 'rejected' };
      if (seen.length === 2) return { submission_state: 'unknown' };
      return { submission_state: 'accepted', task_id: 'middle' };
    },
  });
  for (let i = 0; i < 3; i++) {
    await h.task.submit(async p => { ids.push(p.submission_id); throw new Error('504'); }, undefined, i > 0, {});
  }
  await assert.rejects(h.task.resume(), e => e.startUnknown);
  assert.deepEqual(seen, [2, 1]);
  assert.deepEqual(h.calls, []);
  await h.task.resume();
  assert.deepEqual(seen, [2, 1, 1]);
  assert.deepEqual(h.calls, ['write']);
});

test('未决提交达到后台上限后不再发请求，仍可查询最后一次提交', async () => {
  const requests = [];
  const h = harness({
    lookupSubmission: async identity => {
      assert.equal(identity.submission_id, requests.at(-1).submission_id);
      return { submission_state: 'accepted', task_id: 'accepted' };
    },
  });
  for (let i = 0; i < 35; i++) {
    await h.task.submit(async p => { requests.push(p); throw new Error('504'); }, undefined, i > 0, {});
  }
  assert.equal(requests.length, 34);
  assert.equal(requests.at(-1).replaces_pending_ids.length, 32);
  assert.equal(h.errors.at(-1).startUnknown, true);
  await h.task.resume();
  assert.deepEqual(h.calls, ['write']);
});

test('恢复页面只查询，明确未受理时保留手动重试，重投超时后用新回执找回原输出', async () => {
  const identities = [], submissions = [];
  const h = harness({
    lookupSubmission: async identity => {
      identities.push({ ...identity });
      return identities.length < 3 ? { submission_state: 'rejected' }
        : { submission_state: 'accepted', task_id: 'created' };
    },
    resubmit: async data => { submissions.push(data); throw new Error('timeout'); },
  });
  const input = { url: 'original', selected_field_keys: ['title'] };
  await h.task.submit(async () => { throw new Error('timeout'); }, undefined, false,
    { targetTableId: 'original-table' }, input);
  input.url = 'edited';
  await assert.rejects(h.task.resume(), e => e.startUnknown);
  assert.equal(submissions.length, 0);
  await assert.rejects(h.task.resume(null, null, null, null, true), e => e.startUnknown);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].url, 'original');
  assert.notEqual(submissions[0].submission_id, identities[0].submission_id);
  assert.equal(submissions[0].retry_of_submission_id, identities[0].submission_id);
  let restored;
  await h.task.resume(task => { restored = task; }, null, null, null, true);
  assert.equal(restored.targetTableId, 'original-table');
  assert.equal(identities[2].submission_id, submissions[0].submission_id);
  assert.equal(submissions.length, 1);
});

for (const input of [{ keyword: 'A' }, { url: 'https://mp.weixin.qq.com/s/testA' }]) {
  test(`${input.url ? '作者作品' : '作品搜索'}复制窗口连续重试同一笔失败提交，每轮共用一个新编号`, async t => {
    mockTabStorage(t);
    const key = 'test:submission:base';
    const rejected = () => Object.assign(new Error(input.url ? '积分不足' : '任务提交失败'),
      { apiStatus: -1, retryAfterRecharge: !!input.url });
    const lookupSubmission = async () => ({ submission_state: 'rejected' });
    const original = harness({ lookupSubmission });
    await original.task.submit(async () => { throw rejected(); }, undefined, false, {}, input);
    const copy = sessionStorage.getItem(key);
    const initialId = JSON.parse(copy).identity.submission_id;
    const runWindow = async () => {
      sessionStorage.setItem(key, copy);
      const posts = [];
      const h = harness({ lookupSubmission, resubmit: async body => {
        posts.push(body);
        if (posts.length === 3) throw new Error('connection reset');
        throw rejected();
      } });
      for (let i = 0; i < 3; i++) {
        await assert.rejects(h.task.resume(null, null, null, null, true), e => e.startUnknown);
      }
      assert.equal(JSON.parse(sessionStorage.getItem(key)).identity.submission_id, posts[2].submission_id);
      return posts;
    };
    const first = await runWindow();
    assert.deepEqual(await runWindow(), first);
    const ids = first.map(p => p.submission_id);
    assert.equal(new Set([initialId, ...ids]).size, 4);
    for (const id of ids) assert.match(id, /^[0-9a-f]{32}$/);
    if (input.url) assert.deepEqual(first.map(p => p.retry_of_submission_id), [initialId, ...ids.slice(0, 2)]);
  });
}

test('失败项重试已受理后恢复原轮次，沿用写入游标及原创建身份', async () => {
  const original = { submission_id: 'a'.repeat(32), submission_client: 'b'.repeat(32), submission_base: 'base' };
  const h = harness({
    lookupSubmission: async params => {
      assert.deepEqual(params, { task_id: 'old', retry_generation: 2, retry_request_id: 'c'.repeat(32) });
      return { submission_state: 'accepted', task_id: 'old' };
    },
    resubmit: () => assert.fail('已受理不重发'),
  });
  await h.task.submit(async () => { throw new Error('timeout'); }, undefined, false,
    { taskId: 'old', baseId: 'base', submission: original, retryGeneration: 3, cursor: 'written', writtenCount: 5 },
    { retry_task_id: 'old', retry_generation: 2, retry_request_id: 'c'.repeat(32) });
  let restored;
  await h.task.resume(task => { restored = structuredClone(task); }, null, null, null, true);
  assert.deepEqual(restored.submission, original);
  assert.equal(restored.retryGeneration, 3);
  assert.equal(restored.cursor, 'written');
  await h.tick();
  assert.deepEqual(h.finished, [6]);
});

test('失败项重试提交超时后连续切换两次，始终接替原任务的实际轮次', async () => {
  const original = { submission_id: 'a'.repeat(32), submission_client: 'b'.repeat(32), submission_base: 'base' };
  const h = harness({ lookupSubmission: async () => { throw new Error('查询不可用'); } });
  await h.task.submit(async () => { throw new Error('timeout'); }, undefined, false,
    { taskId: 'old', submission: original, retryGeneration: 2 },
    { retry_task_id: 'old', retry_generation: 1, retry_request_id: 'c'.repeat(32) });
  const submitted = [];
  for (let i = 0; i < 2; i++) {
    await h.task.submit(async params => { submitted.push(params); throw new Error('timeout'); }, undefined, true, {});
  }
  assert.equal(submitted.length, 2);
  for (const params of submitted) {
    assert.equal(params.replaces_submission_id, original.submission_id);
    assert.equal(params.replaces_task_id, 'old');
    assert.equal(params.replaces_generation, 1);
    assert.equal(params.replaces_retry_request_id, 'c'.repeat(32));
  }
  assert.deepEqual(submitted[1].replaces_pending_ids, [submitted[0].submission_id]);
});

test('提交明确失败或排队时保留重试，但积分不足直接说明原因', async () => {
  for (const message of ['任务提交失败', '续跑任务提交失败，请重试', '续跑任务正在排队，请稍后重试', '积分不足']) {
    const h = harness({ lookupSubmission: async () => ({ submission_state: 'pending' }) });
    await h.task.submit(async () => { throw Object.assign(new Error(message), { apiStatus: -1 }); },
      undefined, false, {}, { url: 'original' });
    if (message === '积分不足') {
      assert.equal(h.errors[0].message, message);
      assert.equal(await h.task.resume(), false);
    } else {
      assert.equal(h.errors[0].startUnknown, true);
      await assert.rejects(h.task.resume(), e => e.startUnknown);
    }
  }
});

test('连续启动异常后，重开和再次点击重试都只允许提交最近的输入', async () => {
  const posted = [];
  const h = harness({
    lookupSubmission: async () => ({ submission_state: 'rejected', reason: '任务提交失败' }),
    resubmit: async data => {
      posted.push(data.keyword);
      if (posted.length === 1) throw Object.assign(new Error('积分不足'), { apiStatus: -1 });
      return { taskId: 'new' };
    },
  });
  for (const keyword of ['A', 'B']) {
    await h.task.submit(async () => { throw new Error('timeout'); }, undefined,
      keyword === 'B', { targetTableId: keyword }, { keyword });
  }
  await assert.rejects(h.task.resume(), e => e.startUnknown);
  assert.deepEqual(posted, []);
  const retry = () => h.task.resume(null, null, null, null, true);
  await assert.rejects(retry(), /积分不足/);
  assert.deepEqual(posted, ['B']);
  await retry();
  assert.deepEqual(posted, ['B', 'B']);
  assert.equal(h.saved().targetTableId, 'B');
  h.task.stop();
});

test('查询与重新提交时 API Key 失效，保留回执并提示重新设置', async () => {
  for (const stage of ['lookup', 'resend']) {
    const invalid = Object.assign(new Error('鉴权失败'), { code: 'INVALID_API_KEY' });
    let valid = false;
    const h = harness({
      lookupSubmission: async () => {
        if (!valid && stage === 'lookup') throw invalid;
        return { submission_state: 'rejected' };
      },
      resubmit: async () => {
        if (!valid) throw invalid;
        return { taskId: 'ok' };
      },
    });
    await h.task.submit(async () => { throw new Error('timeout'); }, undefined, false, {}, { keyword: 'A' });
    const retry = () => h.task.resume(null, null, null, null, true);
    await assert.rejects(retry(), /API Key 已失效，请重新设置/);
    valid = true;
    await retry();
    assert.equal(h.saved().taskId, 'ok');
    h.task.stop();
  }
});

test('开始新任务被直接拒绝后可以查旧回执，但不能重发旧输入', async () => {
  const posted = [];
  const h = harness({
    lookupSubmission: async () => ({ submission_state: 'rejected', reason: '任务提交失败' }),
    resubmit: async input => { posted.push(input.keyword); return { taskId: 'A' }; },
  });
  await h.task.submit(async () => { throw new Error('timeout'); }, undefined, false, {}, { keyword: 'A' });
  await assert.rejects(h.task.submit(async () => {
    throw Object.assign(new Error('积分不足'), { apiStatus: -1 });
  }, undefined, true, {}, { keyword: 'B' }), /积分不足/);
  await assert.rejects(h.task.resume(null, null, null, null, true), error => error.startRejected);
  assert.deepEqual(posted, []);
});
