import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskStopConfirmation } from '../src/utils/taskStopConfirmation.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

test('停止响应立即更新原任务，写表未返回时仍确认停止状态', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = deferred(), seen = [];
  const task = { latestStatus: { status: 0, invalid_url_count: 1 }, writtenCount: 0 };
  const confirmation = createTaskStopConfirmation({
    getStatus: () => pending.promise, isActive: () => true,
    onStatus: status => seen.push(status.status),
  });
  t.after(() => confirmation.stop());
  confirmation.start(task, { status: 0, cancel_requested: true });
  assert.equal(task.latestStatus.cancel_requested, true);
  assert.equal(task.latestStatus.invalid_url_count, 1);
  t.mock.timers.tick(2000);
  pending.resolve({ status: 3, cancel_requested: true });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(task.latestStatus.status, 3);
  assert.deepEqual(seen, [0, 3]);
  assert.equal(task.writtenCount, 0);
});

for (const status of [1, 2, 3]) {
  test(`停止响应已是终态 ${status}，立即采用且不继续查询`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const task = { latestStatus: { status: 0, failed: 1 } }, seen = [];
    const confirmation = createTaskStopConfirmation({
      getStatus: () => assert.fail('终态不再查询'), isActive: () => true,
      onStatus: value => seen.push(value.status),
    });
    t.after(() => confirmation.stop());
    confirmation.start(task, { status, cancel_requested: status === 3 });
    t.mock.timers.tick(10000);
    assert.equal(task.latestStatus.status, status);
    assert.equal(task.latestStatus.failed, 1);
    assert.deepEqual(seen, [status]);
  });
}

for (const end of ['stop', 'switch', 'completed']) {
  test(`停止确认等待期间 ${end}，迟到响应不能回退状态或更新界面`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = deferred(), task = { latestStatus: { status: 0 } };
    let active = true, reads = 0, updates = 0;
    const confirmation = createTaskStopConfirmation({
      getStatus: () => { reads++; return pending.promise; }, isActive: () => active,
      onStatus: () => updates++,
    });
    t.after(() => confirmation.stop());
    confirmation.start(task, { status: 0, cancel_requested: true });
    t.mock.timers.tick(2000);
    if (end === 'stop') confirmation.stop();
    else if (end === 'switch') active = false;
    else task.latestStatus = { status: 3, cancel_requested: true };
    pending.resolve({ status: 0, cancel_requested: true });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    t.mock.timers.tick(10000);
    assert.equal(reads, 1);
    assert.equal(updates, 1);
    if (end === 'completed') assert.equal(task.latestStatus.status, 3);
  });
}

test('停止确认读取失败后重试，原任务及已确认状态保持不变', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const task = { latestStatus: { status: 0 } };
  let reads = 0;
  const confirmation = createTaskStopConfirmation({
    getStatus: async () => {
      if (++reads === 1) throw new Error('网络暂不可用');
      return { status: 3 };
    }, isActive: () => true, onStatus() {},
  });
  t.after(() => confirmation.stop());
  confirmation.start(task, { status: 0, cancel_requested: true });
  t.mock.timers.tick(2000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(task.latestStatus.status, 0);
  assert.equal(task.latestStatus.cancel_requested, true);
  t.mock.timers.tick(2000);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(task.latestStatus.status, 3);
  assert.equal(reads, 2);
});
