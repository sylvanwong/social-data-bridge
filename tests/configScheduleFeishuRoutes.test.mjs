import { getDramaCommentEntry } from '../src/utils/dramaFields.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from '@vue/compiler-sfc';
import { parse as parseJS } from '@babel/parser';
import { loadRequestModule, loadScheduleTaskListModule } from './helpers/requestService.mjs';

const pages = [
  ['BloggerInfoFetch', 3], ['BloggerSearch', 2], ['CommentFetch', 2], ['HotListFetch', 2],
  ['KeywordSearch', 2], ['ProfileFetch', 2], ['SearchSuggestions', 2], ['SeriesFetch', 2],
  ['UrlToAttachment', 1], ['VideoCopySummary', 1], ['VideoDataFetch', 2], ['XhsDownload', 1],
];
const environments = [
  ['生产', { VITE_API_BASE_URL: 'https://legacy.example', VITE_FEISHU_API_BASE_URL: 'https://api.socialdatax.com' }, 'https://api.socialdatax.com'],
  ['测试', { VITE_API_BASE_URL: 'https://legacy.example', VITE_FEISHU_API_BASE_URL: 'https://test-lotto.weiyoubot.cn' }, 'https://test-lotto.weiyoubot.cn'],
  ['同源', { VITE_API_BASE_URL: '/', VITE_FEISHU_API_BASE_URL: '/' }, ''],
];

function readSource(page) {
  const text = fs.readFileSync(new URL(page === 'useToolOutputConfig'
    ? '../src/composables/useToolOutputConfig.js' : `../src/components/${page}.vue`, import.meta.url), 'utf8');
  const source = page === 'useToolOutputConfig' ? text : parse(text).descriptor.scriptSetup.content;
  const statements = parseJS(source, { sourceType: 'module' }).program.body;
  const declarations = statements.filter(node => node.type === 'VariableDeclaration').flatMap(node => node.declarations);
  const calls = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'CallExpression' && ['request', 'feishuRequest'].includes(node.callee.name)) {
      const url = node.arguments[0]?.properties?.find(property => property.key.name === 'url')?.value;
      if (url && /TABLE_CONFIGS?_API_PATH/.test(source.slice(url.start, url.end))) calls.push(node);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(statements);
  return { source, declarations, configCalls: calls };
}

function fixture(page, env) {
  const ast = readSource(page), api = loadRequestModule(env), calls = [], notices = [];
  let reply = { sta: 0, data: [] };
  api.service.defaults.adapter = async config => {
    calls.push({ ...config, data: typeof config.data === 'string' ? JSON.parse(config.data) : config.data });
    const data = typeof reply === 'function' ? await reply(config) : reply;
    return { config, status: 200, data };
  };
  const payload = { plugin_type: 'profile_fetch', base_id: 'base', target_table_id: 'target', write_mode: 'append',
    field_mappings: [{ source_key: 'title', target_field_id: 'mapped' }], snapshot: { original: true }, schedule: { enabled: true } };
  const bindings = { dramaEntry: getDramaCommentEntry(), ...api, request: api.service, props: { api_key: 'test-only' },
    auth: () => ({ authorization: 'Bearer test-only' }),
    baseId: 'base', selection: { baseId: 'base' }, getBaseId: async () => 'base',
    pluginType: 'video_copy_summary', payload, taskId: null,
    task: { id: 'legacy-task-id', apiBaseUrl: 'https://old-task.example', apiPathPrefix: '/social/api' }, nextEnabled: false,
    confirm: () => true,
    bitable: { base: { getSelection: async () => ({ baseId: 'base' }) } },
    ElMessage: notice => notices.push(notice), console: { error() {} },
  };
  const evaluate = node => new Function(...Object.keys(bindings), `return (${ast.source.slice(node.start, node.end)});`)(...Object.values(bindings));
  for (const name of [
    'TASK_PLUGIN_TYPE', 'TABLE_CONFIG_API_PATH', 'TABLE_CONFIGS_API_PATH',
  ]) {
    const node = ast.declarations.find(node => node.id.name === name)?.init;
    if (node) bindings[name] = evaluate(node);
  }
  const list = ast.declarations.find(node => node.init?.callee?.name === 'useScheduleTaskList');
  if (list) {
    bindings.useScheduleTaskList = loadScheduleTaskListModule(bindings);
    Object.assign(bindings, evaluate(list.init));
  }
  const invoke = node => new Function(...Object.keys(bindings), `return (async () => (${ast.source.slice(node.start, node.end)}))();`)(...Object.values(bindings));
  const holdReply = () => {
    let release, markStarted;
    const response = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { markStarted = resolve; });
    reply = () => {
      markStarted();
      return response;
    };
    return { started, release };
  };
  return { ...ast, calls, notices, bindings, payload, evaluate, invoke, holdReply, setReply: data => { reply = data; } };
}

for (const [page, count] of [...pages, ['useToolOutputConfig', 1]]) {
  for (const [label, env, base] of environments) {
    test(`${page} ${label}所有输出配置请求统一新来源且保留原三元键和映射`, async () => {
      const f = fixture(page, env);
      const readers = f.calls;
      const nodes = f.configCalls;
      assert.equal(nodes.length, count, '覆盖所有主页面、任务弹窗及共享配置调用点');
      for (const node of nodes) await f.invoke(node);
      assert.equal(readers.length, count);
      for (const call of readers) {
        assert.equal(call.baseURL, base);
        assert.equal(call.headers.authorization, 'Bearer test-only');
        if (call.method === 'get') {
          assert.equal(call.url, '/socialdatax/api/v1/feishu/profile-fetch/table-output-configs');
          assert.deepEqual(call.params, { plugin_type: f.bindings.TASK_PLUGIN_TYPE ?? f.bindings.pluginType, base_id: 'base', version: 'test-version' });
        } else {
          assert.equal(call.method, 'put');
          assert.equal(call.url, '/socialdatax/api/v1/feishu/profile-fetch/table-output-config');
          assert.deepEqual(call.data, { ...f.payload, version: 'test-version' });
        }
      }
    });
  }
}

for (const page of ['ProfileFetch', 'BloggerInfoFetch', 'VideoDataFetch']) {
  for (const [label, env, base] of environments) {
    test(`${page} ${label}定时任务CRUD/toggle管理历史任务也统一新来源`, async () => {
      const f = fixture(page, env);
      const { task, loadTaskList, saveScheduleTask, toggleTaskStatus, deleteTask } = f.bindings;
      await loadTaskList();
      await saveScheduleTask(null, f.payload);
      await saveScheduleTask(task.id, f.payload);
      await toggleTaskStatus({ ...task, enabled: true });
      await deleteTask(task, '历史任务');
      const path = '/socialdatax/api/v1/feishu/schedule/tasks';
      assert.deepEqual(f.calls.map(call => call.method), ['get', 'post', 'put', 'post', 'delete', 'get']);
      assert.deepEqual(f.calls.map(call => call.url), [
        path, path, path + '/legacy-task-id', path + '/legacy-task-id/toggle', path + '/legacy-task-id', path,
      ]);
      assert.ok(f.calls.every(call => call.baseURL === base && call.headers.authorization === 'Bearer test-only'));
      assert.deepEqual(f.calls[0].params, { plugin_type: f.bindings.TASK_PLUGIN_TYPE, base_id: 'base', version: 'test-version' });
      for (const call of f.calls.slice(1, 3)) assert.deepEqual(call.data, { ...f.payload, version: 'test-version' });
      assert.deepEqual(f.calls[4].data, { version: 'test-version' });
      assert.deepEqual(f.calls[3].data, { enabled: false, version: 'test-version' });
    });
  }

  test(`${page}实际定时任务列表保留新旧executor记录，读取失败保留原因并结束加载`, async () => {
    const f = fixture(page, environments[0][1]);
    const rows = [{ id: 'legacy-task-id', enabled: false, snapshot: { title: '历史任务' } },
      { id: 'new-task-id', enabled: true, executor: 'social_service', snapshot: { title: '新任务' } }];
    f.setReply({ sta: 0, data: { list: rows } });
    const load = f.bindings.loadTaskList;
    await load();
    assert.equal(f.calls[0].baseURL, 'https://api.socialdatax.com');
    assert.deepEqual(f.bindings.taskList.value, rows);
    assert.equal(f.bindings.taskListLoading.value, false);
    f.setReply({ sta: -1, msg: '任务管理暂不可用' });
    await load();
    assert.deepEqual(f.bindings.taskList.value, []);
    assert.match(f.notices.at(-1).message, /任务管理暂不可用/);
    assert.equal(f.bindings.taskListLoading.value, false);
  });

  test(`${page}启停只移除已确认不存在的任务`, async () => {
    const f = fixture(page, environments[0][1]);
    const task = { id: 'deleted-task', enabled: true };
    const otherTask = { id: 'other-task', enabled: false };
    f.bindings.taskList.value = [task, otherTask];
    const toggle = f.bindings.toggleTaskStatus;

    f.setReply({ sta: -1, msg: '任务配置已更新，请刷新后重试', data: {} });
    await toggle(task);
    assert.deepEqual(f.bindings.taskList.value, [task, otherTask]);
    assert.equal(f.notices.at(-1).message, '任务配置已更新，请刷新后重试');

    f.setReply({ sta: -1, msg: '任务不存在', data: {} });
    await toggle(task);
    assert.deepEqual(f.bindings.taskList.value, [otherTask]);
    assert.deepEqual(f.notices.map(({ type }) => type), ['error', 'error']);
    assert.equal(f.notices.at(-1).message, '任务不存在');
    assert.deepEqual(f.calls.map(({ method }) => method), ['post', 'post']);
  });

  test(`${page}在途列表返回后不会恢复已确认不存在的任务`, async () => {
    const f = fixture(page, environments[0][1]);
    const task = { id: 'deleted-task', enabled: true };
    const otherTask = { id: 'other-task', enabled: false };
    f.bindings.taskList.value = [task, otherTask];
    const load = f.bindings.loadTaskList;
    const toggle = f.bindings.toggleTaskStatus;
    const finishReads = [];
    let markReadsStarted;
    const readsStarted = new Promise(resolve => { markReadsStarted = resolve; });
    f.setReply(({ method }) => {
      if (method === 'post') return { sta: -1, msg: '任务不存在', data: {} };
      return new Promise(resolve => {
        finishReads.push(resolve);
        if (finishReads.length === 2) markReadsStarted();
      });
    });

    const reads = [load(), load()];
    await readsStarted;
    await toggle(task);
    assert.deepEqual(f.bindings.taskList.value, [otherTask]);

    const updatedOtherTask = { ...otherTask, enabled: true };
    for (const index of [1, 0]) {
      finishReads[index]({ sta: 0, data: [task, updatedOtherTask] });
      await reads[index];
      assert.deepEqual(f.bindings.taskList.value, [updatedOtherTask]);
    }
    assert.deepEqual(f.calls.map(({ method }) => method), ['get', 'get', 'post']);
  });

  test(`${page}同一任务启停期间忽略重复操作，其他任务正常操作，失败可重试`, async () => {
    const f = fixture(page, environments[0][1]);
    const { taskList, toggleTaskStatus, deleteTask, isTaskBusy } = f.bindings;
    const task = { id: 'first', enabled: true };
    const other = { id: 'other', enabled: false };
    taskList.value = [task, other];
    const first = f.holdReply();
    const pending = toggleTaskStatus(task);
    await first.started;
    assert.equal(isTaskBusy(task), true);
    f.setReply({ sta: 0, data: { ...other, enabled: true } });
    await toggleTaskStatus({ ...task });
    await deleteTask(task, '原任务');
    await toggleTaskStatus(other);
    assert.equal(f.calls.length, 2);
    assert.equal(taskList.value[1].enabled, true);
    first.release({ sta: -1, msg: '启停失败' });
    await pending;
    assert.equal(isTaskBusy(task), false);
    assert.equal(taskList.value[0].enabled, true);
    f.setReply({ sta: 0, data: { ...task, enabled: false } });
    await toggleTaskStatus(task);
    assert.equal(taskList.value[0].enabled, false);
  });

  test(`${page}列表读取失败不吞掉启停成功提示`, async () => {
    const f = fixture(page, environments[0][1]);
    const task = { id: 'existing-task', enabled: true };
    f.bindings.taskList.value = [task];
    const toggle = f.bindings.toggleTaskStatus;
    const load = f.bindings.loadTaskList;
    const pending = f.holdReply();

    const change = toggle(task);
    await pending.started;
    f.setReply({ sta: -101, msg: '获取定时任务失败', data: {} });
    await load();
    pending.release({ sta: 0, msg: 'ok', data: { ...task, enabled: false } });
    await change;

    assert.deepEqual(f.bindings.taskList.value, []);
    assert.deepEqual(f.notices.map(({ type, message }) => [type, message]), [
      ['error', '获取定时任务失败'], ['success', '任务状态已更新'],
    ]);
  });
}

test('定时任务列表旧请求失败不清空新列表，也不提前结束新请求的加载', async () => {
  const f = fixture('ProfileFetch', environments[0][1]);
  const { loadTaskList, taskList, taskListLoading } = f.bindings;
  const first = f.holdReply();
  const old = loadTaskList();
  await first.started;
  const second = f.holdReply();
  const next = loadTaskList();
  await second.started;
  first.release({ sta: -1, msg: '旧请求失败' });
  await old;
  assert.equal(taskListLoading.value, true);
  const rows = [{ id: 'latest' }];
  f.setReply({ sta: 0, data: { items: rows } });
  await loadTaskList();
  second.release({ sta: -1, msg: '旧请求失败' });
  await next;
  assert.deepEqual(taskList.value, rows);
  assert.equal(taskListLoading.value, false);
  assert.deepEqual(f.notices, []);
});

test('启停成功后迟到的列表不能覆盖新状态，其他任务正常刷新', async () => {
  const f = fixture('ProfileFetch', environments[0][1]);
  const { taskList, loadTaskList, toggleTaskStatus } = f.bindings;
  const task = { id: 'first', enabled: true, schedule: { enabled: true, trigger_time: '08:00' } };
  taskList.value = [task];
  const delayed = f.holdReply();
  const reading = loadTaskList();
  await delayed.started;
  f.setReply({ sta: 0, data: { task: { enabled: false } } });
  await toggleTaskStatus(task);
  delayed.release({ sta: 0, data: [task, { id: 'other' }] });
  await reading;
  assert.deepEqual(taskList.value, [
    { id: 'first', enabled: false, schedule: { enabled: false, trigger_time: '08:00' } },
    { id: 'other' },
  ]);
});

test('正常新建、历史响应缺少下次执行时间和编辑已结束任务不误报', async () => {
  const f = fixture('ProfileFetch', environments[0][1]);
  for (const next_run_at of [123, undefined]) {
    f.setReply({ sta: 0, data: { enabled: true, next_run_at } });
    await f.bindings.saveScheduleTask(null, f.payload);
  }
  f.setReply({ sta: 0, data: { enabled: true, next_run_at: 0 } });
  await f.bindings.saveScheduleTask('old', f.payload);
  assert.deepEqual(f.notices.map(n => n.type), ['success', 'success', 'success']);
});
