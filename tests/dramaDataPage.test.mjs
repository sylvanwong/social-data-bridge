import test from 'node:test';
import { webcrypto } from 'node:crypto';
globalThis.crypto ??= webcrypto;
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse, compileScript, compileStyle, compileTemplate } from '@vue/compiler-sfc';
import { Window } from 'happy-dom';
import { loadModules, fakeTable } from '../../social-blogger-search/tests/helpers.mjs';
import { loadComponent, mountComponent, flush, deferred, findAll } from '../../social-comment-assistant/tests/helpers/component.mjs';
import { installSDKCells } from './helpers/sdkTable.mjs';
import { bitable, DateFormatter, FieldType, NumberFormatter } from '@lark-base-open/js-sdk';
import { buildProductDetailRequest } from '../src/utils/productDetail.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const text = node => (node.text || '') + (node.children || []).map(text).join('');
async function fixture(t, request, prepare, kind = 'search', extraProps = {}) {
  const commentScope = kind.startsWith('comment:') ? kind.split(':')[1] : '';
  const page = kind.startsWith('comment:') ? 'CommentFetch' : 'DramaOutputFetch';
  const loaded = await loadModules([`/src/components/${page}.vue`, 'vue'], 'development', { root, mockAxios: true });
  t.after(() => loaded.close());
  const component = loaded.modules[0].default, Vue = loaded.modules[1], requests = [], emitted = [];
  loaded.state.axiosHandler = async config => { requests.push(structuredClone(config)); return request ? request(config) : { data: { sta: 0, data: [] } }; };
  loaded.sdk.base.getActiveTable = async () => fakeTable('source', '来源');
  await prepare?.(loaded);
  const filename = `${root}/src/components/${page}.vue`;
  const { descriptor } = parse(fs.readFileSync(filename, 'utf8'));
  const script = compileScript(descriptor, { id: 'product-search' });
  const template = compileTemplate({ source: descriptor.template.content, filename, id: 'product-search', compilerOptions: { bindingMetadata: script.bindings, hoistStatic: false } });
  assert.deepEqual(template.errors, []);
  const render = template.code.replace(/import \{([^}]+)\} from "vue"/, (_, names) => `const {${names.replace(/ as /g, ': ')}} = Vue`).replace('export function render', 'function render');
  const Slot = { setup: (_, { slots }) => () => Vue.h('div', slots.default?.()) };
  const components = Object.fromEntries([...descriptor.template.content.matchAll(/<(el-[\w-]+)/g)].map(([, name]) => [name, Slot]));
  const pageStepper = await loadComponent(fileURLToPath(new URL('../src/components/PageStepper.vue', import.meta.url)));
  const host = mountComponent({ components, setup() { const state = component.setup({ api_key: 'test-only', kind, dramaScope: commentScope, ...extraProps }, { expose() {}, emit: (...args) => emitted.push(args) }); state.TaskFeedback = Slot; state.TaskExecutionResult = Slot; state.PageStepper = pageStepper; return state; }, render: new Function('Vue', `${render};return render`)(Vue) }, { runtime: Vue, components, provides: [[Symbol.for('v-scx'), {}]] });
  let unmounted = false;
  const unmount = () => { if (!unmounted) { host.app.unmount(); unmounted = true; } };
  t.after(unmount);
  for (let i = 0; i < 6; i++) { await new Promise(setImmediate); await flush(); }
  return { ...loaded, ...host, requests, emitted, unmount, storage: loaded.state };
}
const settle = async () => {
  for (let i = 0; i < 6; i++) { await new Promise(setImmediate); await flush(); }
};
const success = data => ({ data: { sta: 0, data } });
test('短剧搜索提交专用路由与原生筛选，输出大ID、零值和空值', async t => {
  const f = await fixture(t, config => {
    if (config.url.endsWith('/search/task') && config.method === 'post') return success({ task_id: 'drama-search' });
    if (config.url.includes('/search/task?')) return success({ status: 1, processed: 1, total: 1 });
    if (config.url.endsWith('/search/list')) return success({ data: config.data.after_id ? [] : [{ series_id: '9234567890123456789', title: '剧名', play_count: 0, rating: null, hot_score_text: '12万热度', actors: ['甲'], ctime: 1796000000 }], next_cursor: 'one', has_more: false });
    return success([]);
  }, async loaded => {
    const original = loaded.sdk.base.addTable;
    loaded.sdk.base.addTable = async options => {
      const result = await original(options); const id = result.tableId; const table = loaded.state.tables.find(row => row.id === id);
      table.fields.push({ id: 'first', name: '文本', type: 1 });
      await installSDKCells(table, bitable); return result;
    };
  });
  f.state.form.value.keyword = '剧名'; f.state.form.value.contentTypes = ['comic'];
  await f.state.handleSubmit();
  assert.deepEqual(f.requests.find(c => c.url.endsWith('/search/task') && c.method === 'post').data.filter_config, { content_types: ['comic'] });
  assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
  assert.equal(f.storage.tables.length, 1);
  const table = f.storage.tables[0], row = table.records[0].fields;
  const value = key => row[table.fields.find(field => field.name === key).id];
  assert.equal(value('剧集ID')[0].text, '9234567890123456789');
  assert.equal(value('播放量'), 0);
  assert.equal(value('评分'), null);
  assert.equal(value('热度原文')[0].text, '12万热度');
  assert.equal(value('提取时间'), 1796000000000);
});

test('剧集详情展开单集仅发一次详情请求，不发逐集或下载请求', async t => {
  const f = await fixture(t, config => config.url.endsWith('/drama/detail')
    ? success({ series_id: '123', title: '剧名', ctime: 1796000000, episodes: [{ video_id: '9234567890123456789', episode_number: 1, title: null }] }) : success([]),
    async loaded => {
      const original = loaded.sdk.base.addTable;
      loaded.sdk.base.addTable = async options => {
        const result = await original(options); const id = result.tableId; const table = loaded.state.tables.find(row => row.id === id);
        table.fields.push({ id: 'first', name: '文本', type: 1 });
        await installSDKCells(table, bitable); return result;
      };
    }, 'episodes');
  f.state.form.value.detailInput = '123';
  await f.state.handleSubmit();
  assert.deepEqual(f.requests.filter(c => c.method === 'post').map(c => [c.url.split('/v1/feishu')[1], c.data]), [['/drama/detail', { series_id: '123' }]]);
  assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
  const table = f.storage.tables[0];
  assert.equal(table.records.length, 1);
  assert.equal(table.records[0].fields[table.fields.find(field => field.name === '单集ID').id][0].text, '9234567890123456789');
  assert.ok(!table.fields.some(field => /下载|播放链接/.test(field.name)));
});

test('详情更新保留旧表字段类型，并经真实SDK转换URL与时间', async t => {
  const table = fakeTable('A', '旧表', [
    { id: 'id', name: '剧集ID', type: FieldType.Text }, { id: 'url', name: '剧集链接', type: FieldType.Url },
    { id: 'plays', name: '播放量', type: FieldType.Text }, { id: 'time', name: '提取时间', type: FieldType.DateTime },
  ], [{ recordId: 'old', fields: { id: [{ type: 'text', text: '123' }], plays: [{ type: 'text', text: '99' }] } }]);
  await installSDKCells(table, bitable);
  const f = await fixture(t, config => config.url.endsWith('/drama/detail')
    ? success({ series_id: '123', title: '剧名', series_url: 'https://example.com/series', ctime: 1796000000, play_count: 0 }) : success([]),
    async loaded => { loaded.state.tables.push(table); }, 'detail');
  f.state.selectedKeys.value = ['series_id', 'series_url', 'play_count', 'ctime'];
  Object.assign(f.state.form.value, { targetType: 'existing', targetTableId: 'A', detailInput: '123' }); await settle();
  await f.state.handleSubmit();
  assert.equal(table.records.length, 1);
  assert.equal(table.fields.find(field => field.id === 'plays').type, FieldType.Text);
  assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
  assert.equal(table.records[0].fields.plays[0].text, '0');
  assert.equal(table.records[0].fields.url[0].link, 'https://example.com/series');
  assert.equal(table.records[0].fields.time, 1796000000000);
});

for (const scope of ['series', 'video']) {
  test(`${scope}评论真实组件固定范围、独立配置、保留ID并使用SDK写入`, async t => {
    const f = await fixture(t, config => {
      if (config.url.endsWith('/comment/task') && config.method === 'post') return success({ task_id: `${scope}-comments` });
      if (config.url.includes('/comment/task?')) return success({ status: 1, processed: 1, total: 1 });
      if (config.url.endsWith('/comment/list')) return success({ data: config.data.after_id ? [] : [{ cid: '9234567890123456789', note_id: '123', comment_scope: scope === 'series' ? '整剧剧评' : '单集评论', social_type: 'hongguo', text: '评论', digg_count: 0, reply_comment_total: null, rating: 0, t_create: 1796000000 }], next_cursor: 'one', has_more: false });
      return success([]);
    }, async loaded => {
      const original = loaded.sdk.base.addTable;
      loaded.sdk.base.addTable = async options => {
        const result = await original(options), table = loaded.state.tables.at(-1);
        table.fields.push({ id: 'first', name: '文本', type: 1 });
        await installSDKCells(table, bitable); return result;
      };
    }, `comment:${scope}`);
    assert.equal(f.state.TASK_PLUGIN_TYPE, `drama_${scope}_comments`);
    assert.equal(f.state.STREAM_TASK_STORAGE_KEY, `drama_${scope}_comments_stream_task_v1`);
    assert.equal(f.state.FIELD_SELECTION_STORAGE_KEY, `drama_${scope}_comments_selected_fields_v1`);
    assert.equal(f.state.formData.value.mode, 'manual');
    assert.ok(!text(f.root).includes('评论排序'));
    await f.state.postNoteTask('', '123', { pages: 1, reply_pages: -1, hongguo_comment_scope: 'wrong', social_type: 'xhs', sort_type: 'oldest' });
    const call = f.requests.find(c => c.url.endsWith('/comment/task') && c.method === 'post');
    assert.equal(call.data.hongguo_comment_scope, scope);
    assert.equal(call.data.social_type, 'hongguo');
    assert.equal(call.data.sort_type, 'default');
    assert.ok(!('level' in call.data));
    assert.ok(!call.data.selected_field_keys.includes('note_url'));
    assert.ok(!call.data.selected_field_keys.includes('ip_label'));
    const table = f.storage.tables.at(-1), row = table.records[0].fields;
    assert.ok(table.name.startsWith(scope === 'series' ? '红果整剧剧评' : '红果单集评论'));
    const value = name => row[table.fields.find(field => field.name === name).id];
    assert.equal(value('评论ID')[0].text, '9234567890123456789');
    assert.equal(value('点赞数'), 0);
    assert.equal(value('回复数'), null);
    assert.equal(value('评论时间'), 1796000000000);
    assert.equal(value(scope === 'series' ? '剧集ID' : '单集ID')[0].text, '123');
    assert.equal(table.fields.some(field => field.name === '剧评评分'), scope === 'series');
    assert.ok(!table.fields.some(field => ['剧集链接', '单集链接', 'IP属地'].includes(field.name)));
    const source = fakeTable('source', '来源', [{ id: 'ids', name: 'ID', type: 1 }], [
      { recordId: 'r1', fields: { ids: [{ type: 'text', text: '9234567890123456789' }] } },
      { recordId: 'r2', fields: { ids: [{ type: 'text', text: '123,456' }] } },
    ]);
    assert.deepEqual(await f.state.getNoteUrlsByFieldId(source, ['r1', 'r2'], 'ids'), ['9234567890123456789', '123', '456']);
  });
}

test('详情写入失败后恢复使用结果快照，不重复请求详情或新建表', async t => {
  let fail = true, detailCalls = 0;
  const table = fakeTable('A', '表', [{ id: 'id', name: '单集ID', type: 1 }]);
  await installSDKCells(table, bitable);
  const add = table.addRecords;
  table.addRecords = async rows => { if (fail) throw new Error('模拟宿主写入失败'); return add(rows); };
  const f = await fixture(t, config => {
    if (config.url.endsWith('/drama/detail')) { detailCalls++; return success({ series_id: '123', episodes: [{ video_id: '456', episode_number: 1 }] }); }
    return success([]);
  }, async loaded => loaded.state.tables.push(table), 'episodes');
  f.state.selectedKeys.value = ['video_id'];
  Object.assign(f.state.form.value, { targetType: 'existing', targetTableId: 'A', detailInput: '123' }); await settle();
  await f.state.handleSubmit();
  assert.equal(f.state.hasRecoverableTask.value, true);
  assert.equal(detailCalls, 1);
  assert.equal(f.storage.saved.drama_episodes_stream_task_v1.resultSnapshot.items[0].video_id, '456');
  fail = false;
  await f.state.resumeSavedTask();
  assert.equal(detailCalls, 1);
  assert.equal(table.records.length, 1);
  assert.equal(f.storage.tables.length, 1);
});


async function wrapperFixture(t, read = async () => null, mode = 'detail') {
  const Vue = await import('vue');
  let child;
  const Child = { props: ['kind', 'recoveryOnly'], emits: ['busy', 'back'], setup(props, { slots, emit }) {
    child = { props, emit };
    return () => Vue.h('div', { 'data-kind': props.kind }, slots['input-extra']?.());
  } };
  const component = await loadComponent(`${root}/src/components/DramaDataFetch.vue`, {
    'vue': Vue, './DramaOutputFetch.vue': { default: Child },
    '@lark-base-open/js-sdk': { bitable: { bridge: { getData: read }, base: { getSelection: async () => ({ baseId: 'base' }) } } },
  });
  const Slot = { setup: (_, { slots }) => () => Vue.h('div', slots.default?.()) };
  const host = mountComponent({ setup: () => () => Vue.h(component, { mode, api_key: 'test-only' }) }, {
    runtime: Vue, components: { 'el-form-item': Slot, 'el-radio-group': Slot, 'el-radio': Slot, 'el-button': Slot },
  });
  t.after(() => host.app.unmount());
  await settle();
  return { ...host, get child() { return child; } };
}

test('剧集详情直接显示整剧输出，不再提供整剧与分集列表切换', async t => {
  const f = await wrapperFixture(t);
  assert.equal(f.child.props.kind, 'detail');
  assert.equal(f.child.props.recoveryOnly, false);
  assert.equal(findAll(f.root, node => node.props?.['aria-label'] === '详情输出类型').length, 0);
});

test('旧版分集待写任务仍有恢复入口，但不能通过它新建分集任务', async t => {
  const f = await wrapperFixture(t, async () => ({ taskId: 'old-episodes', baseId: 'base' }));
  assert.equal(f.child.props.kind, 'episodes');
  assert.equal(f.child.props.recoveryOnly, true);
  assert.match(text(f.root), /旧版分集/);
  const page = await fixture(t, undefined, undefined, 'episodes', { recoveryOnly: true });
  page.state.form.value.detailInput = '123';
  await page.state.handleSubmit();
  assert.equal(page.requests.filter(call => call.url.endsWith('/drama/detail')).length, 0);
});

test('其他多维表格的旧分集进度不会切换当前详情入口', async t => {
  const f = await wrapperFixture(t, async () => ({ taskId: 'old-episodes', baseId: 'other-base' }));
  assert.equal(f.child.props.kind, 'detail');
  assert.equal(f.child.props.recoveryOnly, false);
});

test('旧进度读取失败保留原错误，同页重试后再开放详情', async t => {
  let calls = 0;
  const f = await wrapperFixture(t, async () => { if (!calls++) throw new Error('读取进度失败'); return null; });
  assert.equal(f.child, undefined);
  assert.match(text(f.root), /读取进度失败/);
  const retry = findAll(f.root, node => text(node) === '重试' && node.props?.onClick)[0];
  assert.ok(retry);
  await retry.props.onClick(); await settle();
  assert.equal(f.child.props.kind, 'detail');
});

for (const selected of [true, false]) {
  test(`分集汇总写入已有文本映射列，勾选=${selected}，保留原记录和未选列`, async t => {
    const table = fakeTable('A', '旧表', [
      { id: 'id', name: '剧集ID', type: FieldType.Text },
      { id: 'summary', name: '全集清单', type: FieldType.Text },
      { id: 'untouched', name: '其他列', type: FieldType.Text },
    ], [{ recordId: 'old', fields: { id: [{ type: 'text', text: '123' }], summary: [{ type: 'text', text: '旧分集' }], untouched: [{ type: 'text', text: '保留' }] } }]);
    await installSDKCells(table, bitable);
    const f = await fixture(t, config => config.url.endsWith('/drama/detail')
      ? success({ series_id: '123', episodes: [{ video_id: '456', episode_number: 1 }, { video_id: '789', episode_number: 2, title: '重逢' }] })
      : success([{ target_table_id: 'A', write_mode: 'upsert', field_mappings: selected ? [{ source_key: 'episodes_info', target_field_id: 'summary' }] : [] }]),
    async loaded => loaded.state.tables.push(table), 'detail');
    f.state.selectedKeys.value = selected ? ['series_id', 'episodes_info'] : ['series_id'];
    Object.assign(f.state.form.value, { targetType: 'existing', targetTableId: 'A', detailInput: '123' }); await settle();
    await f.state.handleSubmit();
    assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
    assert.equal(table.records.length, 1);
    assert.equal(table.records[0].recordId, 'old');
    assert.equal(table.fields.length, 3);
    assert.equal(table.fields.find(field => field.id === 'summary').type, FieldType.Text);
    assert.equal(table.records[0].fields.summary[0].text, selected ? '第1集｜单集ID：456\n第2集｜单集ID：789' : '旧分集');
    assert.equal(table.records[0].fields.untouched[0].text, '保留');
  });
}

test('详情分集汇总新建表只写一行，恢复复用文本快照且只请求一次详情', async t => {
  let fail = true, calls = 0;
  const f = await fixture(t, config => {
    if (config.url.endsWith('/drama/detail')) { calls++; return success({ series_id: '123', title: '剧名', episodes: [
      { video_id: '9234567890123456789', episode_number: 1 }, { video_id: '456', episode_number: 2, title: '重逢' },
    ] }); }
    return success([]);
  }, async loaded => {
    const original = loaded.sdk.base.addTable;
    loaded.sdk.base.addTable = async options => {
      const result = await original(options), table = loaded.state.tables.at(-1);
      table.fields.push({ id: 'first', name: '文本', type: 1 });
      await installSDKCells(table, bitable);
      const add = table.addRecords;
      table.addRecords = async rows => { if (fail) throw new Error('模拟宿主写入失败'); return add(rows); };
      return result;
    };
  }, 'detail');
  f.state.selectedKeys.value = ['series_id', 'title', 'episodes_info'];
  f.state.form.value.detailInput = '123';
  await f.state.handleSubmit();
  assert.equal(f.state.hasRecoverableTask.value, true);
  const saved = f.storage.saved.drama_detail_stream_task_v1;
  assert.equal(saved.resultSnapshot.items.length, 1);
  assert.equal(saved.resultSnapshot.items[0].episodes_info, '第1集｜单集ID：9234567890123456789\n第2集｜单集ID：456');
  assert.ok(!('episodes' in saved.resultSnapshot.items[0]));
  fail = false;
  await f.state.resumeSavedTask();
  assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
  assert.equal(calls, 1);
  assert.equal(f.storage.tables.length, 1);
  const table = f.storage.tables[0];
  assert.equal(table.records.length, 1);
  const column = table.fields.find(field => field.name === '分集信息');
  assert.equal(column.type, FieldType.Text);
  assert.equal(table.records[0].fields[column.id][0].text, '第1集｜单集ID：9234567890123456789\n第2集｜单集ID：456');
});


for (const scope of ['series', 'video']) {
  test(`${scope}评论旧字段选择和映射不再用于新任务，已有链接与属地列保留原值`, async t => {
    const url = 'https://example.org/hongguo';
    const fields = [
      { id: 'id', name: '评论ID', type: FieldType.Text },
      { id: 'body', name: '评论内容', type: FieldType.Text },
      { id: 'link', name: scope === 'series' ? '剧集链接' : '单集链接', type: FieldType.Url },
      { id: 'ip', name: 'IP属地', type: FieldType.Text },
    ];
    const table = fakeTable('A', '原评论表', fields, [{ recordId: 'old', fields: {
      id: [{ type: 'text', text: '9234567890123456789' }], body: [{ type: 'text', text: '旧评论' }],
      link: [{ type: 'url', link: url, text: url }], ip: [{ type: 'text', text: '原属地' }],
    } }]);
    await installSDKCells(table, bitable);
    const f = await fixture(t, config => {
      if (config.url.endsWith('/comment/task') && config.method === 'post') return success({ task_id: `new-${scope}` });
      if (config.url.includes('/comment/task?')) return success({ status: 1, processed: 1, total: 1 });
      if (config.url.endsWith('/comment/list')) return success({ data: config.data.after_id ? [] : [{ cid: '9234567890123456789', text: '新评论', note_url: 'https://example.org/new', ip_label: '新属地' }], next_cursor: 'one', has_more: false });
      return success([{ target_table_id: 'A', write_mode: 'upsert', field_mappings: [
        { source_key: 'text', target_field_id: 'body' }, { source_key: 'note_url', target_field_id: 'link' }, { source_key: 'ip_label', target_field_id: 'ip' },
      ] }]);
    }, loaded => {
      loaded.state.tables.push(table);
      loaded.state.saved = { [`drama_${scope}_comments_selected_fields_v1`]: ['cid', 'text', 'note_url', 'ip_label'] };
    }, `comment:${scope}`);
    Object.assign(f.state.formData.value, { radio: 2, table_id: 'A' });
    await f.state.applyTableOutputConfig('A');
    assert.deepEqual(f.state.selectedFieldKeys.value, ['cid', 'text']);
    assert.deepEqual(f.state.mappingDraft.value.map(item => item.source_key), ['text']);
    await f.state.postNoteTask('A', '123', { pages: 1, reply_pages: -1 });
    assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
    assert.equal(table.records.length, 1);
    assert.equal(table.fields.length, 4);
    assert.equal(table.records[0].fields.body[0].text, '新评论');
    assert.equal(table.records[0].fields.link[0].link, url);
    assert.equal(table.records[0].fields.ip[0].text, '原属地');
  });

  test(`${scope}评论旧追加待核对任务沿用原链接属地字段及顺序，恢复不重复新增`, async t => {
    const url = 'https://example.org/hongguo';
    const cid = '9234567890123456789';
    const table = fakeTable('A', '原评论表', [
      { id: 'id', name: '评论ID', type: FieldType.Text },
      { id: 'link', name: scope === 'series' ? '剧集链接' : '单集链接', type: FieldType.Url },
      { id: 'body', name: '评论内容', type: FieldType.Text },
      { id: 'ip', name: 'IP属地', type: FieldType.Text },
    ], [{ recordId: 'already-written', fields: {
      id: [{ type: 'text', text: cid }], link: [{ type: 'url', link: url, text: url }],
      body: [{ type: 'text', text: '评论' }], ip: [{ type: 'text', text: '上海' }],
    } }]);
    await installSDKCells(table, bitable);
    const f = await fixture(t, config => {
      if (config.url.includes('/comment/task?')) return success({ status: 1, processed: 1, total: 1 });
      if (config.url.endsWith('/comment/list')) return success({ data: config.data.after_id ? [] : [{ cid, note_url: url, text: '评论', ip_label: '上海' }], next_cursor: 'one', has_more: false });
      return success([]);
    }, loaded => {
      loaded.state.tables.push(table);
    }, `comment:${scope}`);
    await f.sdk.bridge.setData(`drama_${scope}_comments_stream_task_v1`, {
      taskId: `legacy-${scope}`, baseId: 'base-1', dramaScope: scope, targetTableId: 'A', cursor: '', writtenCount: 0,
      writeMode: 'append', selectedFieldKeys: ['cid', 'note_url', 'text', 'ip_label'],
      pendingCommentWrite: true, pendingWriteCount: 1,
      fieldMappings: [{ source_key: 'cid', target_field_id: 'id' }, { source_key: 'note_url', target_field_id: 'link' }, { source_key: 'text', target_field_id: 'body' }, { source_key: 'ip_label', target_field_id: 'ip' }],
      appendState: { pendingCount: 1, fieldIds: ['id', 'link', 'body', 'ip'], matchKeys: [cid], knownRecordIds: [] },
    });
    await f.state.resumeCommentTask();
    assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
    const saved = f.storage.saved[`drama_${scope}_comments_stream_task_v1`];
    assert.equal(saved.cursor, 'one');
    assert.equal(saved.pendingCommentWrite, false);
    assert.equal(saved.appendState, undefined);
    assert.equal(table.records.length, 1);
    assert.equal(table.records[0].recordId, 'already-written');
    assert.equal(table.fields.length, 4);
    assert.equal(f.requests.filter(config => config.url.endsWith('/comment/task') && config.method === 'post').length, 0);
  });
}

test('普通作品评论继续输出作品链接和IP属地', async t => {
  const url = 'https://example.org/post';
  const f = await fixture(t, config => {
    if (config.url.endsWith('/comment/task') && config.method === 'post') return success({ task_id: 'social-comments' });
    if (config.url.includes('/comment/task?')) return success({ status: 1, processed: 1, total: 1 });
    if (config.url.endsWith('/comment/list')) return success({ data: config.data.after_id ? [] : [{ cid: '123', note_url: url, ip_label: '上海' }], next_cursor: 'one', has_more: false });
    return success([]);
  }, loaded => {
    const original = loaded.sdk.base.addTable;
    loaded.sdk.base.addTable = async options => {
      const result = await original(options), table = loaded.state.tables.at(-1);
      table.fields.push({ id: 'first', name: '文本', type: FieldType.Text });
      await installSDKCells(table, bitable);
      return result;
    };
  }, 'comment:');
  await f.state.postNoteTask('', url, { pages: 1, reply_pages: -1 });
  assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
  const table = f.storage.tables.at(-1);
  const value = name => table.records[0].fields[table.fields.find(field => field.name === name).id];
  assert.equal(value('作品链接')[0].link, url);
  assert.equal(value('IP属地')[0].text, '上海');
});

const installNewTableCells = loaded => {
  const add = loaded.sdk.base.addTable;
  loaded.sdk.base.addTable = async options => {
    const result = await add(options);
    const table = loaded.state.tables.find(row => row.id === result.tableId);
    table.fields.push({ id: 'first', name: '文本', type: FieldType.Text });
    await installSDKCells(table, bitable);
    return result;
  };
};
const installDramaSource = (loaded, values, { type = FieldType.Text, selected = ['r2'], id = 'source-A' } = {}) => {
  const source = fakeTable(id, '输入表', [{ id: `${id}-input`, name: '输入内容', type }],
    values.map((value, index) => ({ recordId: `r${index + 1}`, fields: { [`${id}-input`]: value } })));
  source.getActiveView = async () => ({ id: `${id}-view`,
    getFieldMetaList: async () => source.fields,
    getSelectedRecordIdList: async () => selected,
    getVisibleRecordIdListByPage: async () => ({ recordIds: source.records.map(row => row.recordId), hasMore: false }),
  });
  loaded.sdk.base.getActiveTable = async () => source;
  return source;
};

for (const scope of ['n', 'all', 'selected']) {
  test(`短剧搜索从表格读取${scope}范围，忽略空值并按顺序去重关键词`, async t => {
    const f = await fixture(t, config => {
      if (config.url.endsWith('/search/task') && config.method === 'post') return success({ task_id: 'table-search' });
      if (config.url.includes('/search/task?')) return success({ status: 0, processed: 0, total: 100 });
      return success({ data: [], has_more: false });
    }, loaded => installDramaSource(loaded, [
      [{ type: 'text', text: '霸' }, { type: 'text', text: '总' }], '重生，逆袭', '', '霸总\n甜宠',
    ]));
    assert.match(text(f.root), /从表格选取/);
    assert.match(text(f.root), /手动输入/);
    Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope, rowCount: 2 });
    await settle();
    assert.match(text(f.root), /输入行范围/);
    await f.state.handleSubmit();
    const sent = f.requests.find(config => config.url.endsWith('/search/task') && config.method === 'post');
    assert.ok(sent, JSON.stringify(f.storage.notices));
    assert.equal(sent.data.keyword, scope === 'selected' ? '重生\n逆袭' : scope === 'n' ? '霸总\n重生\n逆袭' : '霸总\n重生\n逆袭\n甜宠');
    assert.equal(sent.data.pages, 1);
    const saved = f.storage.saved.drama_search_stream_task_v1;
    assert.equal(saved.formData.inputMode, 'table');
    assert.equal(saved.formData.keyword, sent.data.keyword);
  });
}

test('剧集详情从表格读取多条ID和链接，复用同一新表并保留大ID', async t => {
  const url = 'https://novelquickapp.com/s/valid-share/';
  const f = await fixture(t, config => config.url.endsWith('/drama/detail')
    ? success({ series_id: config.data.series_id || '456', title: '剧名' }) : success([]), loaded => {
    installDramaSource(loaded, ['9234567890123456789', [{ type: 'url', link: url, text: '分享链接' }], '9234567890123456789']);
    installNewTableCells(loaded);
  }, 'detail');
  assert.match(text(f.root), /从表格选取/);
  Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'all' });
  f.state.selectedKeys.value = ['series_id', 'title'];
  await settle();
  await f.state.handleSubmit();
  assert.deepEqual(f.requests.filter(config => config.url.endsWith('/drama/detail')).map(config => config.data), [{ series_id: '9234567890123456789' }, { url }]);
  assert.equal(f.storage.tables.length, 1);
  const table = f.storage.tables[0], id = table.fields.find(field => field.name === '剧集ID').id;
  assert.deepEqual(table.records.map(row => row.fields[id][0].text), ['9234567890123456789', '456']);
});

test('剧集详情表格批量写入失败后按原输入及结果快照恢复，不重读来源或重复请求已获取详情', async t => {
  let fail = true;
  const table = fakeTable('A', '目标表', [{ id: 'id', name: '剧集ID', type: FieldType.Text }]);
  await installSDKCells(table, bitable);
  const add = table.addRecords;
  table.addRecords = async rows => { if (fail) throw new Error('宿主写入失败'); return add(rows); };
  let source;
  const f = await fixture(t, config => config.url.endsWith('/drama/detail') ? success({ series_id: config.data.series_id }) : success([]), loaded => {
    loaded.state.tables.push(table);
    source = installDramaSource(loaded, ['123', '456']);
  }, 'detail');
  Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'all', targetType: 'existing', targetTableId: 'A' });
  f.state.selectedKeys.value = ['series_id'];
  await settle();
  await f.state.handleSubmit();
  assert.equal(f.state.hasRecoverableTask.value, true);
  assert.equal(f.requests.filter(config => config.url.endsWith('/drama/detail')).length, 1);
  const saved = f.storage.saved.drama_detail_stream_task_v1;
  assert.deepEqual(saved.sourceSnapshot.manualUrls, ['123', '456']);
  assert.equal(saved.resultSnapshot.items[0].series_id, '123');
  source.records = [];
  fail = false;
  await f.state.resumeSavedTask();
  assert.deepEqual(f.requests.filter(config => config.url.endsWith('/drama/detail')).map(config => config.data.series_id), ['123', '456']);
  assert.deepEqual(table.records.map(row => row.fields.id[0].text), ['123', '456']);
});

test('剧集详情停止后写完当前已获取结果，不再请求剩余输入', async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, async config => {
    if (config.url.endsWith('/drama/detail')) { entered.resolve(); await release.promise; return success({ series_id: config.data.series_id }); }
    return success([]);
  }, loaded => { installDramaSource(loaded, ['123', '456']); installNewTableCells(loaded); }, 'detail');
  Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'all' });
  f.state.selectedKeys.value = ['series_id'];
  await settle();
  const pending = f.state.handleSubmit();
  await entered.promise;
  await f.state.cancelTask();
  release.resolve();
  await pending;
  assert.equal(f.requests.filter(config => config.url.endsWith('/drama/detail')).length, 1);
  assert.equal(f.storage.tables[0].records.length, 1);
  const saved = f.storage.saved.drama_detail_stream_task_v1;
  assert.equal(saved.localCancelled, true);
  assert.equal(saved.writtenCount, 1);
});

test('表格没有选中行或源字段读取失败时不创建任务或目标表，保留原始错误', async t => {
  const f = await fixture(t, () => success([]), loaded => installDramaSource(loaded, ['剧名'], { selected: [] }));
  Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'selected' });
  await settle();
  await f.state.handleSubmit();
  assert.ok(f.storage.notices.some(notice => /选择至少一行/.test(notice.message)));
  assert.equal(f.requests.filter(config => config.url.endsWith('/search/task')).length, 0);
  const source = await f.sdk.base.getActiveTable();
  source.getFieldById = async () => { throw new Error('无权读取输入字段'); };
  f.state.form.value.scope = 'all';
  await f.state.handleSubmit();
  assert.ok(f.storage.notices.some(notice => /无权读取输入字段/.test(notice.message)));
  assert.equal(f.requests.filter(config => config.url.endsWith('/search/task')).length, 0);
  assert.equal(f.storage.tables.length, 0);
});

test('输入字段读取失败可原地重试，切表后匹配唯一同名字段并忽略旧表晚返回', async t => {
  let sourceA, change;
  const f = await fixture(t, () => success([]), loaded => {
    sourceA = installDramaSource(loaded, ['原表关键词']);
    loaded.sdk.base.onSelectionChange = handler => { change = handler; return () => {}; };
  });
  const getView = sourceA.getActiveView;
  sourceA.getActiveView = async () => { throw new Error('原视图暂不可读'); };
  f.state.form.value.inputMode = 'table';
  await settle();
  assert.match(text(f.root), /原视图暂不可读/);
  sourceA.getActiveView = getView;
  f.state.form.value.sourceFieldId = 'source-A-input';
  await f.state.loadSourceFields();
  assert.equal(f.state.sourceError.value, '');
  const waiting = deferred(), entered = deferred();
  sourceA.getActiveView = async () => { entered.resolve(); return waiting.promise; };
  const oldRead = f.state.loadSourceFields();
  await entered.promise;
  const sourceB = installDramaSource({ sdk: f.sdk }, ['新表关键词'], { id: 'source-B' });
  change({ data: { tableId: sourceB.id, viewId: 'source-B-view' } });
  await settle();
  assert.equal(f.state.form.value.sourceFieldId, 'source-B-input');
  waiting.resolve(await getView());
  await oldRead;
  assert.deepEqual(f.state.sourceFields.value.map(field => field.id), ['source-B-input']);
  assert.equal(f.state.form.value.sourceFieldId, 'source-B-input');
});

test('切换手动输入后不受迟到的字段读取影响，关键词仍使用手动内容', async t => {
  const entered = deferred(), waiting = deferred();
  const f = await fixture(t, config => {
    if (config.url.endsWith('/search/task') && config.method === 'post') return success({ task_id: 'manual-search' });
    if (config.url.includes('/search/task?')) return success({ status: 1, processed: 0, total: 0 });
    return success({ data: [] });
  }, loaded => {
    const source = installDramaSource(loaded, ['表格关键词']);
    const getView = source.getActiveView;
    source.getActiveView = async () => { entered.resolve(); await waiting.promise; return getView(); };
  });
  f.state.form.value.inputMode = 'table';
  await entered.promise;
  Object.assign(f.state.form.value, { inputMode: 'manual', keyword: '手动关键词' });
  await settle();
  waiting.resolve();
  await settle();
  assert.equal(f.state.sourceLoading.value, false);
  assert.deepEqual(f.state.sourceFields.value, []);
  await f.state.handleSubmit();
  assert.equal(f.requests.find(config => config.url.endsWith('/search/task') && config.method === 'post').data.keyword, '手动关键词');
});

for (const phase of ['source', 'detail']) {
  test(`剧集详情${phase}等待时卸载，不继续请求或创建目标表`, async t => {
    const entered = deferred(), release = deferred();
    const f = await fixture(t, async config => {
      if (config.url.endsWith('/drama/detail')) {
        entered.resolve(); await release.promise;
        return success({ series_id: '123' });
      }
      return success([]);
    }, loaded => {
      const source = installDramaSource(loaded, ['123', '456']);
      if (phase === 'source') {
        const getField = source.getFieldById;
        source.getFieldById = async id => {
          const field = await getField(id), getValue = field.getValue;
          return { ...field, getValue: async recordId => { entered.resolve(); await release.promise; return getValue(recordId); } };
        };
      }
      installNewTableCells(loaded);
    }, 'detail');
    Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'all' });
    await settle();
    const pending = f.state.handleSubmit();
    await entered.promise;
    f.unmount();
    release.resolve();
    await pending;
    assert.equal(f.storage.tables.length, 0);
    assert.equal(f.requests.filter(config => config.url.endsWith('/drama/detail')).length, phase === 'source' ? 0 : 1);
  });
}

test('详情表格追加响应丢失后只补写缺失结果，保留历史同ID行且不重复付费获取', async t => {
  const table = fakeTable('A', '旧表', [{ id: 'id', name: '剧集ID', type: FieldType.Text }],
    [{ recordId: 'historical', fields: { id: [{ type: 'text', text: '123' }] } }]);
  await installSDKCells(table, bitable);
  let fail = true;
  const add = table.addRecords;
  table.addRecords = async rows => { const result = await add(rows); if (fail) throw new Error('追加成功但响应丢失'); return result; };
  const f = await fixture(t, config => config.url.endsWith('/drama/detail') ? success({ series_id: config.data.series_id }) : success([]), loaded => {
    loaded.state.tables.push(table); installDramaSource(loaded, ['123', '456']);
  }, 'detail');
  Object.assign(f.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'all', targetType: 'existing', targetTableId: 'A' });
  f.state.selectedKeys.value = ['series_id'];
  await settle();
  f.state.form.value.writeMode = 'append';
  await settle();
  await f.state.handleSubmit();
  assert.equal(table.records.length, 2);
  assert.equal(f.state.hasRecoverableTask.value, true);
  fail = false;
  await f.state.resumeSavedTask();
  assert.equal(f.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(f.storage.notices));
  assert.deepEqual(table.records.map(row => row.fields.id[0].text), ['123', '123', '456']);
  assert.equal(table.records[0].recordId, 'historical');
  assert.deepEqual(f.requests.filter(config => config.url.endsWith('/drama/detail')).map(config => config.data.series_id), ['123', '456']);
});

test('重新进入详情后从原队列和已保存结果恢复，源表不可访问也不重复已获取的请求', async t => {
  const table = fakeTable('A', '目标表', [{ id: 'id', name: '剧集ID', type: FieldType.Text }]);
  await installSDKCells(table, bitable);
  let fail = true;
  const add = table.addRecords;
  table.addRecords = async rows => { if (fail) throw new Error('暂不可写'); return add(rows); };
  const calls = [];
  const request = config => {
    if (config.url.endsWith('/drama/detail')) { calls.push(config.data.series_id); return success({ series_id: config.data.series_id }); }
    return success([]);
  };
  const first = await fixture(t, request, loaded => {
    loaded.state.tables.push(table); installDramaSource(loaded, ['123', '456']);
  }, 'detail');
  Object.assign(first.state.form.value, { inputMode: 'table', sourceFieldId: 'source-A-input', scope: 'all', targetType: 'existing', targetTableId: 'A' });
  first.state.selectedKeys.value = ['series_id'];
  await settle();
  await first.state.handleSubmit();
  const saved = structuredClone(first.storage.saved.drama_detail_stream_task_v1);
  first.unmount();
  fail = false;
  const second = await fixture(t, request, loaded => {
    loaded.state.tables.push(table);
    loaded.state.saved = { drama_detail_stream_task_v1: saved };
    loaded.sdk.base.getActiveTable = async () => { throw new Error('原来源表已删除'); };
  }, 'detail');
  await settle();
  assert.equal(second.state.latestExecutionResult.value?.reason || '', '', JSON.stringify(second.storage.notices));
  assert.deepEqual(calls, ['123', '456']);
  assert.deepEqual(table.records.map(row => row.fields.id[0].text), ['123', '456']);
});

test('详情本地任务身份保存失败时不发送付费请求', async t => {
  const f = await fixture(t, () => success([]), loaded => {
    const set = loaded.sdk.bridge.setData;
    loaded.sdk.bridge.setData = async (key, value) => {
      if (key === 'drama_detail_stream_task_v1' && value?.taskId) throw new Error('无法保存本地队列');
      return set(key, value);
    };
  }, 'detail');
  f.state.form.value.detailInput = '123';
  await f.state.handleSubmit();
  assert.equal(f.requests.filter(config => config.url.endsWith('/drama/detail')).length, 0);
  assert.equal(f.storage.tables.length, 0);
  assert.equal(f.state.hasRecoverableTask.value, true);
  assert.match(f.state.latestExecutionResult.value.reason, /无法保存本地队列/);
});
