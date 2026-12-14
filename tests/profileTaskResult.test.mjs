import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProfileTaskResult, profileTaskResultStatus } from '../src/utils/profileTaskResult.mjs';

test('作者作品任务结果保留主页成功失败、作品数量和请求次数', () => {
  const result = buildProfileTaskResult({
    task_id: 'task-1', status: 1, total: 3, processed: 3,
    succeeded: 2, failed: 1, request_count: 3, fetched_count: 128,
    start: 100, end: 130,
  }, { writtenCount: 120 }, '2026-11-24T09:00:00Z');
  assert.deepEqual(result, {
    status: 'partial', emptyConfirmed: false, retryNotice: '', taskId: 'task-1', total: 3, inputCount: 3, processed: 3, skippedCount: 0, unprocessedCount: 0,
    succeeded: 2, failed: 1, requestCount: 3, fetchedCount: 128,
    executionDurationSeconds: null, finishedAt: '2026-11-24T09:00:00Z', reason: '', scopeWarning: '', scopeWarningText: '', rerunHint: '', writtenCount: 120, failedItems: [], failureReasons: [],
  });
});

test('作者作品失败原因按数量汇总，同数量保持首次出现顺序', () => {
  const result = buildProfileTaskResult({
    status: 1, succeeded: 1, failed: 4,
    failed_items: [
      { url: 'a', reason: '请求超时' }, { url: 'b', reason: '主页不可访问' },
      { url: 'c', reason: '主页不可访问' }, { url: 'd' },
    ],
    invalid_url_count: 1, invalid_items: [{ url: 'e', reason: '请求超时' }],
  });
  assert.deepEqual(result.failureReasons, [
    { reason: '请求超时', count: 2 }, { reason: '主页不可访问', count: 2 }, { reason: '未返回具体原因', count: 1 },
  ]);
});

test('作者作品最近结果兼容旧状态字段并区分停止和失败', () => {
  assert.equal(profileTaskResultStatus({ status: 3 }), 'stopped');
  assert.equal(profileTaskResultStatus({ status: 2 }), 'interrupted');
  const result = buildProfileTaskResult({
    status: 2, succeeded_urls: 1, failed_urls: 2, fetched_count: 4, reason: '平台失败',
  }, { taskId: 'task-2', writtenCount: 3 }, '2026-11-23T00:00:00.000Z');
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 2);
  assert.equal(result.fetchedCount, 4);
  assert.equal(result.reason, '平台失败');
  assert.equal(result.finishedAt, '2026-11-23T00:00:00.000Z');
});

test('按作者统计终态，停止优先；有失败但无明细的旧任务保留真实计数', () => {
  assert.equal(profileTaskResultStatus({ status: 1, failed_urls: 2, succeeded_urls: 0 }), 'failed');
  assert.equal(profileTaskResultStatus({ status: 3, failed: 2, succeeded: 1 }), 'stopped');
  assert.equal(profileTaskResultStatus({ status: 1, failed: 0 }), 'completed');
  const result = buildProfileTaskResult({ status: 1, succeeded: 1, failed: 2,
    failed_items: [{ url: 'a', reason: '主页不可访问' }, { url: 'b' }] }, { writtenCount: 0 });
  assert.deepEqual(result.failedItems, [{ url: 'a', reason: '主页不可访问' }, { url: 'b', reason: '未返回具体原因' }]);
  assert.equal(result.writtenCount, 0);
});
