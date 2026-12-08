<script setup>
import TaskExecutionResult from './TaskExecutionResult.vue';
import { buildTaskExecutionResult } from '../utils/taskExecutionResult.mjs';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { bitable, DateFormatter, FieldType, NumberFormatter } from '@lark-base-open/js-sdk';
import { ElMessage } from 'element-plus';
import { feishuRequest, buildFeishuApiPath, FEISHU_API_BASE_URL, FEISHU_API_PATH_PREFIX } from '@/utils/request';
import { useSocialData } from '../composables/useSocialData';
import { useTaskFeedback } from '../composables/useTaskFeedback.mjs';
import { createTableConfigSaver, parseTableConfigList } from '../utils/tableOutputConfig.mjs';
import { buildDramaSearchRequest, createDramaFields, normalizeDramaItem, normalizeDramaEpisodes, DRAMA_CONTENT_TYPES } from '../utils/dramaFields.mjs';
import { useIncrementalTask } from '../composables/useIncrementalTask';
import { useDramaSourceInput } from '../composables/useDramaSourceInput.mjs';
import { getPendingWriteLimit } from '../utils/taskWriteState.mjs';
import { getTaskStoppingText } from '../utils/taskStopText';
import TaskFeedback from './TaskFeedback.vue';
import PageStepper from './PageStepper.vue';

const latestExecutionResult = ref(null);

const props = defineProps({ api_key: String, kind: { type: String, default: 'search' }, recoveryOnly: Boolean });
const emit = defineEmits(['back', 'busy']);
// Keep legacy episode fields and recovery isolated from the current detail output.
const kind = props.kind;
const pluginType = `drama_${kind}`;
const title = ({ search: '短剧搜索', detail: '剧集详情', episodes: '剧集详情·分集列表' })[kind];
const uniqueKey = kind === 'episodes' ? 'video_id' : 'series_id';
const resultKind = kind === 'search' ? 'dramaSearch' : 'dramaDetail';
const FIELD_CONFIG = createDramaFields(kind, { FieldType, DateFormatter, NumberFormatter });
const selectedKeys = ref(FIELD_CONFIG.filter(field => field.defaultSelected).map(field => field.key));
const form = ref({ keyword: '', detailInput: '', contentTypes: [],
  inputMode: 'manual', sourceFieldId: '', scope: 'n', rowCount: 5,
  range: 'pages', pages: 1, targetType: 'new', targetTableId: '', writeMode: 'upsert' });
const loading = ref(false), stopping = ref(false), ready = ref(false);
const submitting = ref(false), clearing = ref(false), hasRecoverableTask = ref(false), requiresReopen = ref(false);
const activeTaskId = ref('');
const tableOptions = ref([]), targetFields = ref([]), mappings = ref([]), mappingExpanded = ref(false);
const targetLoading = ref(false), targetError = ref(''), loadedTableId = ref('');
const configSaveErrors = ref({});
const saveError = computed(() => form.value.targetType === 'existing' ? configSaveErrors.value[form.value.targetTableId] || '' : '');
const pendingConfigSaves = ref({});
const configSaving = computed(() => form.value.targetType === 'existing' && !!pendingConfigSaves.value[form.value.targetTableId]);
const configSavingMessage = '正在保存字段映射…';
const hasPendingConfigSave = computed(() => Object.values(pendingConfigSaves.value).some(count => count > 0));
const backDisabled = computed(() => loading.value || submitting.value || hasPendingConfigSave.value);
watch([backDisabled, hasRecoverableTask], () => emit('busy', backDisabled.value || hasRecoverableTask.value), { immediate: true });
let backSaveNotice;
const clearBackSaveNotice = () => {
  const notice = backSaveNotice;
  backSaveNotice = undefined;
  notice?.close();
};
const handleBack = event => {
  if (loading.value || submitting.value) return;
  if (hasPendingConfigSave.value) {
    if (!backSaveNotice) {
      const headerBottom = event.currentTarget.parentElement.getBoundingClientRect().bottom;
      const notice = ElMessage({
        message: configSavingMessage, type: 'info', plain: true, duration: 0,
        offset: headerBottom + 8,
        customClass: 'drama-output-back-save-notice',
        onClose: () => { if (backSaveNotice === notice) backSaveNotice = undefined; },
      });
      backSaveNotice = notice;
    }
    return;
  }
  emit('back');
};
const feedback = useTaskFeedback({ executionResult: latestExecutionResult });
const { toastVisible, toastText, toastType, taskNotice } = feedback;
const { createAndWriteData, validateTableFields } = useSocialData(() => title, '', FIELD_CONFIG);
let disposed = false, readId = 0, applying = false;
let selectedKeysBeforeRecovery;
const drafts = new Map();
const latestConfigSaves = new Map();
const headers = () => ({ authorization: `Bearer ${props.api_key}` });
const platformFields = computed(() => FIELD_CONFIG);
const activeKeys = computed(() => platformFields.value.filter(field => selectedKeys.value.includes(field.key)).map(field => field.key));
const isCompleteMapping = row => Boolean(row.source_key && row.target_field_id);
const isMappingVisible = row => {
  return !row.source_key || activeKeys.value.includes(row.source_key);
};
const visibleMappings = computed(() => mappings.value.map((row, index) => ({ row, index }))
  .filter(({ row }) => isMappingVisible(row)));
const hasIncompleteMappings = computed(() => visibleMappings.value.some(({ row }) => !isCompleteMapping(row)));
const incompleteMappingMessage = '请完成字段映射，或删除未完成的映射';
const toFieldMapping = ({ source_key, target_field_id }) => ({ source_key, target_field_id });
const addMapping = () => {
  mappings.value.push({ source_key: '', target_field_id: '' });
};
const allSelected = computed(() => platformFields.value.every(field => selectedKeys.value.includes(field.key)));
const partlySelected = computed(() => !allSelected.value && activeKeys.value.length > 1);
const outputReady = computed(() => !loading.value && !targetLoading.value && !targetError.value && loadedTableId.value === form.value.targetTableId && !!loadedTableId.value);
const fieldSelectionLocked = computed(() => {
  const { targetType, targetTableId } = form.value;
  return targetType === 'existing' && !!targetTableId && !outputReady.value && !drafts.has(targetTableId);
});
const updateSelectedKeys = keys => {
  if (!fieldSelectionLocked.value) selectedKeys.value = keys;
};
const toggleAll = checked => {
  updateSelectedKeys(FIELD_CONFIG.filter(field => platformFields.value.includes(field)
    ? checked || field.required : selectedKeys.value.includes(field.key)).map(field => field.key));
};
const mappingFieldUsed = (index, key, value) => mappings.value.some((row, i) =>
  i !== index && row[key] === value && (isCompleteMapping(row) || isMappingVisible(row)));
const sourceOptions = index => platformFields.value.filter(field => selectedKeys.value.includes(field.key)).map(field => ({ ...field,
  disabled: mappingFieldUsed(index, 'source_key', field.key) }));
const targetOptions = index => targetFields.value.map(field => ({ ...field,
  disabled: mappingFieldUsed(index, 'target_field_id', field.id) }));
const updateMapping = (index, key, value) => {
  const row = mappings.value[index];
  const next = { ...row, [key]: value };
  if (isCompleteMapping(next)) {
    const duplicateSource = mappingFieldUsed(index, 'source_key', next.source_key);
    const duplicateTarget = mappingFieldUsed(index, 'target_field_id', next.target_field_id);
    if (duplicateSource || duplicateTarget) {
      const field = duplicateSource ? '源字段' : '目标字段';
      ElMessage({ type: 'warning', plain: true, message: `该${field}已被其他映射使用，请更换${field}` });
      return;
    }
  }
  row[key] = value;
};
const assertMounted = value => { if (disposed) { const error = new Error('页面已离开'); error.stopPolling = true; throw error; } return value; };
const { sourceFields, sourceLoading, sourceError, loadSourceFields, readInputs } = useDramaSourceInput({
  form, kind, assertMounted, isBusy: () => loading.value || submitting.value || hasRecoverableTask.value,
});

const configPath = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-config');
const saveConfig = createTableConfigSaver(async config => {
  assertMounted();
  const baseId = (await bitable.base.getSelection()).baseId; assertMounted();
  const response = await feishuRequest({ url: configPath, method: 'put', headers: headers(), data: { ...config, base_id: baseId } });
  if (response.data?.sta !== 0) throw new Error(response.data?.msg || '保存表格配置失败');
});
const loadTarget = async () => {
  if (loading.value || hasRecoverableTask.value) return;
  const id = ++readId, tableId = form.value.targetTableId;
  loadedTableId.value = ''; targetFields.value = []; targetError.value = '';
  targetLoading.value = true;
  const owns = () => !disposed && id === readId && form.value.targetType === 'existing' && tableId === form.value.targetTableId;
  try {
    if (!tableId || form.value.targetType !== 'existing') return;
    const table = await bitable.base.getTableById(tableId); if (!owns()) return;
    const fields = await table.getFieldMetaList(); if (!owns()) return;
    const baseId = (await bitable.base.getSelection()).baseId; if (!owns()) return;
    const response = await feishuRequest({ url: `${configPath}s`, method: 'get', headers: headers(), params: { base_id: baseId, plugin_type: pluginType } });
    if (!owns()) return;
    if (response.data?.sta !== 0) throw new Error(response.data?.msg || '读取表格配置失败');
    const cloud = parseTableConfigList(response.data.data).find(row => row.target_table_id === tableId);
    const config = drafts.get(tableId) || cloud || { write_mode: 'upsert', field_mappings: [] };
    applying = true;
    form.value.writeMode = config.write_mode === 'append' ? 'append' : 'upsert';
    mappings.value = (config.field_mappings || []).filter(row => !row.source_key || selectedKeys.value.includes(row.source_key)).map(row => ({ ...row }));
    applying = false;
    // 配置回显不能替换已有草稿，否则在途保存会丢失归属。
    if (!drafts.has(tableId)) drafts.set(tableId, { write_mode: form.value.writeMode, field_mappings: mappings.value.map(row => ({ ...row })) });
    targetFields.value = fields; loadedTableId.value = tableId;
  } catch (error) { if (owns()) targetError.value = error?.message || '读取表格配置失败'; }
  finally { if (!disposed && id === readId) targetLoading.value = false; }
};
const persistOutput = async () => {
  if (disposed || applying || !outputReady.value) return;
  const tableId = loadedTableId.value;
  const draft = { write_mode: form.value.writeMode, field_mappings: mappings.value.map(row => ({ ...row })) };
  drafts.set(tableId, draft);
  if (hasIncompleteMappings.value) return;
  const request = {
    targetTableId: tableId, target_table_id: tableId, plugin_type: pluginType,
    write_mode: draft.write_mode, field_mappings: draft.field_mappings.filter(isCompleteMapping).map(toFieldMapping),
  };
  latestConfigSaves.set(tableId, request);
  configSaveErrors.value[tableId] = '';
  pendingConfigSaves.value[tableId] = (pendingConfigSaves.value[tableId] || 0) + 1;
  try {
    await saveConfig(request);
  } catch (error) {
    if (!disposed && latestConfigSaves.get(tableId) === request) configSaveErrors.value[tableId] = error.message;
  } finally {
    if (latestConfigSaves.get(tableId) === request) latestConfigSaves.delete(tableId);
    if (!disposed) {
      pendingConfigSaves.value[tableId]--;
      if (!hasPendingConfigSave.value) clearBackSaveNotice();
    }
  }
};
const retrySave = () => {
  if (hasIncompleteMappings.value) {
    ElMessage({ message: incompleteMappingMessage, type: 'error', plain: true, duration: 3000 });
    return;
  }
  return persistOutput();
};
watch([() => form.value.writeMode, mappings], persistOutput, { deep: true, flush: 'sync' });
watch([() => form.value.targetType, () => form.value.targetTableId], loadTarget);
watch(selectedKeys, keys => {
  if (!ready.value || loading.value) return;
  mappings.value = mappings.value.filter(row => !row.source_key || keys.includes(row.source_key));
  // 配置重读期间也保留已加载草稿的删减；云端保存仍等待 outputReady。
  const draft = form.value.targetType === 'existing' && drafts.get(form.value.targetTableId);
  if (draft && !applying && !submitting.value && !hasRecoverableTask.value) {
    draft.field_mappings = draft.field_mappings.filter(row => !row.source_key || keys.includes(row.source_key));
  }
  void bitable.bridge.setData(`${pluginType}_fields_v1`, [...keys]).catch(error => { if (!disposed) ElMessage({ type: 'error', message: error.message }); });
}, { deep: true });
const loadTables = async () => {
  try { const tables = await bitable.base.getTableMetaList(); if (!disposed) tableOptions.value = tables; }
  catch (error) { if (!disposed) ElMessage({ type: 'error', message: error.message || '读取表格列表失败' }); }
};
onMounted(async () => {
  await loadTables();
  try {
    const keys = await bitable.bridge.getData(`${pluginType}_fields_v1`); if (disposed) return;
    if (Array.isArray(keys)) selectedKeys.value = FIELD_CONFIG.filter(field => field.required || keys.includes(field.key)).map(field => field.key);
    ready.value = true;
  } catch (error) { if (!disposed) { ready.value = true; ElMessage({ type: 'error', message: '读取字段选择失败，已使用默认字段' }); } }
  if (!disposed && props.api_key) await resumeSavedTask();
});
onUnmounted(() => { disposed = true; readId++; clearBackSaveNotice(); searchTask.stop(); });
const path = (task, endpoint) => buildFeishuApiPath('/v1/feishu/drama/search' + endpoint, task.apiPathPrefix ?? FEISHU_API_PATH_PREFIX);
const stopText = task => getTaskStoppingText(task, '短剧数据');
const restoreTask = async (task, restoring = false) => {
  if (disposed) return;
  if (task.dramaKind !== kind) throw new Error('任务与当前短剧入口不匹配，请返回原入口恢复');
  hasRecoverableTask.value = true; loading.value = true; activeTaskId.value = task.taskId;
  stopping.value = Number(task.latestStatus?.status) === 3 || !!task.latestStatus?.cancel_requested;
  if (restoring && task.formData) {
    selectedKeysBeforeRecovery ??= [...selectedKeys.value];
    applying = true;
    form.value = { ...form.value, ...JSON.parse(JSON.stringify(task.formData)), inputMode: task.formData.inputMode || 'manual' };
    selectedKeys.value = [...task.selectedFieldKeys];
    mappings.value = (task.fieldMappings || []).map(row => ({ ...row }));
    await nextTick(); applying = false;
  }
  if (!disposed) feedback.progress(stopping.value ? stopText(task) : restoring ? '正在恢复未完成的短剧数据获取任务…' : '任务已创建，正在准备获取短剧数据…');
};
const restoreUserOutputSelection = async () => {
  if (!selectedKeysBeforeRecovery) return;
  selectedKeys.value = selectedKeysBeforeRecovery;
  selectedKeysBeforeRecovery = undefined;
  // 先恢复勾选再解锁，避免把任务回显或收尾当成用户编辑。
  await nextTick();
};
const searchTask = useIncrementalTask({
  requestStop: task => cancelTask(task),
  storageKey: `${pluginType}_stream_task_v1`, operationTimeoutMs: 180000,
  isTerminal: status => [1, 2, 3].includes(Number(status.status)),
  getStatus: async task => {
    if (task.detailQueue) {
      const total = task.sourceSnapshot.manualUrls.length, processed = Number(task.cursor || 0);
      return { sta: 0, data: { status: task.localCancelled ? 3 : processed >= total ? 1 : 0, processed, total, succeeded: processed, failed: 0 } };
    }
    return task.resultSnapshot ? { sta: 0, data: { status: task.localCancelled ? 3 : 1, processed: 1, total: 1 } }
      : (await feishuRequest({ url: path(task, `/task?task_id=${encodeURIComponent(task.taskId)}`), method: 'get', baseURL: task.apiBaseUrl ?? FEISHU_API_BASE_URL, headers: headers() })).data;
  },
  getResults: async task => {
    if (task.detailQueue) {
      const index = Number(task.cursor || 0), inputs = task.sourceSnapshot.manualUrls;
      const hasItem = index < inputs.length && (!task.localCancelled || !!task.resultSnapshot.items[index]);
      return { data: hasItem ? [{ input: inputs[index] }] : [], next_cursor: String(index + 1),
        has_more: !task.localCancelled && index + 1 < inputs.length };
    }
    if (task.resultSnapshot) {
      const start = Number(task.cursor || 0), limit = getPendingWriteLimit(task, 40) ?? 40;
      const rows = task.resultSnapshot.items.slice(start, start + limit);
      return { sta: 0, data: { data: rows, count: task.resultSnapshot.items.length,
        next_cursor: String(start + rows.length), has_more: start + rows.length < task.resultSnapshot.items.length } };
    }
    return (await feishuRequest({ url: path(task, '/list'), method: 'post', baseURL: task.apiBaseUrl ?? FEISHU_API_BASE_URL,
      headers: headers(), data: { task_id: task.taskId, after_id: task.cursor || '', limit: getPendingWriteLimit(task, 40) ?? 40 } })).data;
  },
  writeBatch: async (items, task, controls) => {
    if (task.detailQueue) {
      const index = Number(task.cursor || 0);
      if (!task.resultSnapshot.items[index]) {
        await controls.assertCanWrite(); assertMounted();
        feedback.progress(`正在获取第 ${index + 1}/${task.sourceSnapshot.manualUrls.length} 部剧的详情，已写入 ${task.writtenCount || 0} 条短剧数据，请勿关闭插件`);
        const input = task.sourceSnapshot.manualUrls[index];
        const response = await feishuRequest({ url: buildFeishuApiPath('/v1/feishu/drama/detail', task.apiPathPrefix ?? FEISHU_API_PATH_PREFIX),
          method: 'post', baseURL: task.apiBaseUrl ?? FEISHU_API_BASE_URL, headers: headers(),
          data: /^[1-9]\d{0,18}$/.test(input) ? { series_id: input } : { url: input } });
        controls.assertActive(); assertMounted();
        if (response.data?.sta !== 0 || !response.data.data) throw new Error(response.data?.msg || '获取剧集详情失败');
        task.resultSnapshot.items[index] = normalizeDramaItem(kind, response.data.data);
      }
      // 先保存本次付费结果，写入失败后使用原快照，不重复获取。
      await controls.saveProgress();
      items = [task.resultSnapshot.items[index]];
    }
    const reconcile = task.pendingWrite ?? !!task.targetTableId;
    task.pendingWrite = reconcile;
    const resumingInitialization = !!task.targetTableId && task.initializingTableId === task.targetTableId && !reconcile;
    const appendState = task.writeMode === 'append' ? (task.appendState ||= {}) : undefined;
    const rows = kind === 'episodes' ? items : items.map(item => normalizeDramaItem(kind, item));
    const result = await createAndWriteData(rows, task.targetTableId ? 'stream' : '', task.taskId, task.targetTableId || '', task.selectedFieldKeys, {
      stopAfterCurrentBatch: true, uniqueKey, writeMode: task.writeMode || 'upsert',
      initializingTableId: task.initializingTableId, reconcile, skipFieldDisplayConfig: !resumingInitialization,
      ...(appendState ? { appendState, fieldOrder: task.selectedFieldKeys } : {}),
      assertActive: controls.assertActive, fieldMappings: task.fieldMappings || [], upsertCacheKey: task.taskId,
      assertCanWrite: controls.assertCanWrite,
      onProgress: message => { if (!disposed) feedback.progress(stopping.value ? stopText(task) : message, { stopping: stopping.value }); },
      onTableInitialized: async () => { controls.assertActive(); task.initializingTableId = ''; await controls.saveProgress(); },
      onBeforeWrite: async () => { controls.assertActive(); task.pendingWrite = true; task.pendingWriteCount = rows.length; await controls.saveProgress(); },
      onTargetTableReady: async id => { controls.assertActive(); task.targetTableId = id; task.initializingTableId = id; await controls.saveProgress(); },
    });
    controls.assertActive(); task.targetTableId = result?.tableId || task.targetTableId;
    task.pendingWrite = false; delete task.pendingWriteCount;
  },
  onProgress: (status, task, phase) => {
    if (disposed) return;
    clearing.value = phase === 'clearing';
    if (clearing.value) { feedback.progress('正在清理任务进度…'); return; }
    if (Number(status.status) === 3 || status.cancel_requested) stopping.value = true;
    const processed = Number(status.processed) || 0, total = Number(status.total) || 0;
    feedback.progress(stopping.value ? stopText(task) : `${kind === 'search' ? `已处理 ${total ? `${processed}/${total}` : processed} 个搜索页，` : task.detailQueue ? `已处理 ${processed}/${total} 部剧，` : '详情已获取，'}已写入 ${task.writtenCount || 0} 条短剧数据，请勿关闭插件，关闭将中断数据写入`, { stopping: stopping.value });
  },
  onWriting: (items, task) => { if (!disposed) feedback.progress(stopping.value ? stopText(task) : `正在写入 ${items.length} 条短剧数据，已写入 ${task.writtenCount || 0} 条短剧数据，请勿关闭插件，关闭将中断数据写入`, { stopping: stopping.value }); },
  onFinish: async (status, task) => {
    if (disposed) return;
    latestExecutionResult.value = buildTaskExecutionResult(status, task, { kind: resultKind });
    await restoreUserOutputSelection();
    if (disposed) return;
    clearing.value = false; loading.value = false; stopping.value = false; activeTaskId.value = ''; hasRecoverableTask.value = false;
    if (form.value.targetType === 'existing') void loadTarget();
    if (Number(status.status) === 2) feedback.fail(`短剧数据获取失败，已写入 ${task.writtenCount || 0} 条短剧数据：${status.reason || '获取失败'}`);
    else feedback.finish(`${Number(status.status) === 3 ? '任务已停止' : '处理完成'}，已写入 ${task.writtenCount || 0} 条短剧数据${status.scope_warning ? '。' + status.scope_warning : ''}`, { stopped: Number(status.status) === 3, empty: !task.writtenCount, successCount: task.writtenCount });
  },
  onError: (error, task) => {
    if (disposed) return;
    latestExecutionResult.value = { ...buildTaskExecutionResult(task?.latestStatus, task || {}, { kind: resultKind }), status: task?.taskId || error.taskCreated || error.requiresReopen ? 'paused' : 'interrupted', reason: error?.response?.data?.msg || error.message || '任务已暂停' };
    clearing.value = false; loading.value = false; stopping.value = false; activeTaskId.value = '';
    hasRecoverableTask.value = !!task?.taskId || !!error.taskCreated; requiresReopen.value = !!error.requiresReopen;
    feedback.fail(error, { persist: hasRecoverableTask.value, requiresReopen: requiresReopen.value });
  },
});
const resumeSavedTask = async (endMissingTarget = false, expectedTask) => {
  if (disposed || loading.value || requiresReopen.value) return;
  if (endMissingTarget === 'paused') {
    if (!feedback.endPausedAction.value) return;
    return feedback.endMissingTargetTask(loading, hasRecoverableTask, requiresReopen, undefined, restoreUserOutputSelection, feedback.endPausedAction);
  }
  if (endMissingTarget && feedback.missingTargetAction?.value) {
    return feedback.endMissingTargetTask(loading, hasRecoverableTask, requiresReopen, task => resumeSavedTask(false, task), restoreUserOutputSelection);
  }
  loading.value = true;
  latestExecutionResult.value = null;
  let fallbackEndAction = feedback.endPausedAction?.value;
  feedback.begin('正在检查未完成任务…');
  try {
    const resumed = await searchTask.resume(task => {
      fallbackEndAction = null;
      return restoreTask(task, true);
    }, expectedTask, async () => {
      await restoreUserOutputSelection();
      hasRecoverableTask.value = false;
    });
    if (!resumed && !disposed) {
      loading.value = false;
      if (hasRecoverableTask.value) feedback.fail('未读取到当前表格的恢复进度，请核对当前多维表格和已写入结果后重试恢复', { persist: true });
      else feedback.hide();
    }
  } catch (error) {
    if (disposed) return;
    loading.value = false; hasRecoverableTask.value = true; requiresReopen.value = !!error.requiresReopen;
    feedback.fail(error, { persist: true, requiresReopen: requiresReopen.value, fallbackEndAction });
  }
};
const handleSubmit = async () => {
  if (disposed || requiresReopen.value || loading.value || submitting.value || !ready.value) return;
  if (props.recoveryOnly && !hasRecoverableTask.value) return;
  if (hasRecoverableTask.value) return resumeSavedTask();
  const input = JSON.parse(JSON.stringify(form.value));
  const keys = [...activeKeys.value], fieldMappings = input.targetType === 'existing' ? visibleMappings.value.map(({ row }) => toFieldMapping(row)) : [];
  submitting.value = true;
  try {
    if (!props.api_key) throw new Error('请先在首页配置 API Key');
    const sourceSnapshot = await readInputs(input); assertMounted();
    if (!sourceSnapshot.manualUrls.length) throw new Error(kind === 'search' ? '没有可用的短剧关键词，请检查输入内容' : '没有可用的剧集ID或整剧分享链接，请检查输入内容');
    if (kind === 'search') input.keyword = sourceSnapshot.manualUrls.join('\n');
    else if (sourceSnapshot.manualUrls.some(value => !/^[1-9]\d{0,18}$/.test(value) && !/https?:\/\//.test(value))) throw new Error('请输入有效的剧集ID或整剧分享链接');
    const searchInput = kind === 'search' ? buildDramaSearchRequest(input) : null;
    const detailInput = sourceSnapshot.manualUrls[0];
    if (input.targetType === 'existing' && (!input.targetTableId || !outputReady.value)) throw new Error(targetError.value || '请等待目标表配置就绪，或重新读取配置');
    if (!fieldMappings.every(isCompleteMapping)) throw new Error(incompleteMappingMessage);
    const targetId = input.targetType === 'existing' ? input.targetTableId : '';
    latestExecutionResult.value = null;
    feedback.begin('正在启动短剧数据获取…');
    loading.value = true; stopping.value = false;
    if (targetId) await validateTableFields(targetId, keys, {
      uniqueKey, writeMode: input.writeMode, fieldMappings, formatFieldsOnCreate: true,
      assertActive: assertMounted, throwOnError: true, onProgress: feedback.progress,
    });
    assertMounted();
    await searchTask.submit(async () => {
      let identity;
      if (kind === 'search') {
        const response = await feishuRequest({ url: buildFeishuApiPath('/v1/feishu/drama/search/task'), method: 'post', headers: headers(),
          data: { ...searchInput, selected_field_keys: keys } });
        if (response.data?.sta !== 0 || !response.data.data?.task_id) throw new Error(response.data?.msg || '创建任务未返回任务ID');
        identity = { taskId: response.data.data.task_id };
      } else if (kind === 'detail') {
        identity = { taskId: crypto.randomUUID(), detailQueue: true, sourceSnapshot, resultSnapshot: { items: [] } };
      } else {
        const response = await feishuRequest({ url: buildFeishuApiPath('/v1/feishu/drama/detail'), method: 'post', headers: headers(),
          data: /^[1-9]\d{0,18}$/.test(detailInput) ? { series_id: detailInput } : { url: detailInput } });
        if (response.data?.sta !== 0 || !response.data.data) throw new Error(response.data?.msg || '获取剧集详情失败');
        const detail = response.data.data;
        const items = kind === 'episodes' ? normalizeDramaEpisodes(detail) : [normalizeDramaItem(kind, detail)];
        // Persist the paid result before any SDK write. Recovery only drains this snapshot.
        identity = { taskId: crypto.randomUUID(), resultSnapshot: { items } };
      }
      return { ...identity, dramaKind: kind, pendingWrite: false, apiBaseUrl: FEISHU_API_BASE_URL, apiPathPrefix: FEISHU_API_PATH_PREFIX,
        formData: input, selectedFieldKeys: keys, fieldMappings, writeMode: input.writeMode, targetTableId: targetId };
    }, task => restoreTask(task));
  } catch (error) {
    if (!disposed) {
      if (loading.value) feedback.fail(error);
      else {
        feedback.hide();
        ElMessage({ message: error?.response?.data?.msg || error?.message || String(error), type: 'error', plain: true, duration: 3000 });
      }
      loading.value = false;
    }
  }
  finally { if (!disposed) submitting.value = false; }
};
const cancelTask = async (savedTask) => {
  const task = savedTask || searchTask.getActiveTask();
  if (!task?.taskId || (!savedTask && (stopping.value || clearing.value))) return;
  if (!savedTask) {
    stopping.value = true; feedback.progress(stopText(task), { stopping: true });
  }
  try {
    if (task.resultSnapshot || task.detailQueue) {
      task.localCancelled = true;
      return { status: 3, cancel_requested: true };
    }
    const response = await feishuRequest({ url: path(task, '/task/cancel'), method: 'post', baseURL: task.apiBaseUrl ?? FEISHU_API_BASE_URL, headers: headers(), data: { task_id: task.taskId } });
    if (response.data?.sta !== 0) throw new Error(response.data?.msg || '停止任务失败');
    return response.data.data;
  } catch (error) {
    if (savedTask) throw error;
    if (disposed || searchTask.getActiveTask() !== task || clearing.value) return;
    stopping.value = Number(task.latestStatus?.status) === 3 || !!task.latestStatus?.cancel_requested;
    ElMessage({ type: 'error', message: error.message || '停止任务失败' });
    feedback.progress(stopping.value ? stopText(task) : `任务继续执行，已写入 ${task.writtenCount || 0} 条短剧数据`);
  }
};
const actionState = computed(() => requiresReopen.value ? 'reopen' : clearing.value ? 'clearing' : stopping.value ? 'stopping' : loading.value && activeTaskId.value ? 'running' : loading.value || submitting.value || !ready.value || (form.value.inputMode === 'table' && sourceLoading.value) ? 'submitting' : hasRecoverableTask.value ? 'recoverable' : 'idle');
const actionText = computed(() => props.recoveryOnly && actionState.value === 'idle' ? '旧任务已完成' : feedback.endingMissingTarget?.value ? '正在结束任务…' : ({ reopen: '请重新进入插件恢复', clearing: '执行中…', stopping: '正在停止…', running: '停止任务', submitting: '准备中…', recoverable: feedback.missingTargetAction?.value ? '结束本次任务' : '恢复任务', idle: '立即执行' })[actionState.value]);
const handleAction = () => actionState.value === 'running' ? cancelTask() : actionState.value === 'recoverable' ? resumeSavedTask(true) : actionState.value === 'idle' ? handleSubmit() : undefined;
</script>

<template>
  <div class="sub-page drama-output">
    <div class="sub-page-header">
      <span class="sub-page-back" :aria-disabled="backDisabled" @click="handleBack"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="16" height="16"><polyline points="15 18 9 12 15 6" /></svg></span>
      <span class="sub-page-title">{{ title }}</span>
    </div>
    <div class="form-card">
      <div :inert="loading || submitting || hasRecoverableTask || requiresReopen || !ready ? '' : null" :aria-busy="loading">
        <el-form class="form" label-position="top">
          <section class="settings-section" aria-labelledby="drama-output-settings">
            <h2 id="drama-output-settings" class="settings-section-heading"><span class="settings-step">1</span>获取设置</h2>
            <p class="sub-hint">平台：红果</p>
            <slot name="input-extra" />
            <el-form-item>
              <div class="c-label">{{ kind === 'search' ? '关键词来源' : '剧集ID或整剧分享链接来源' }}</div>
              <el-radio-group v-model="form.inputMode" class="source-mode-radio" aria-label="输入来源">
                <el-radio value="table">从表格选取</el-radio>
                <el-radio value="manual">手动输入</el-radio>
              </el-radio-group>
            </el-form-item>
            <template v-if="form.inputMode === 'table'">
              <el-form-item>
                <div class="c-label">{{ kind === 'search' ? '关键词字段' : '剧集ID或整剧分享链接字段' }}</div>
                <el-select v-model="form.sourceFieldId" filterable :loading="sourceLoading" :disabled="sourceLoading" placeholder="输入字段名称搜索或选择"
                  style="width:100%" @visible-change="visible => visible && loadSourceFields()">
                  <el-option v-for="field in sourceFields" :key="field.id" :label="field.name" :value="field.id" />
                </el-select>
                <div v-if="sourceLoading" class="sub-hint" role="status">正在读取输入字段…</div>
                <div v-else-if="sourceError" class="source-error" role="alert">{{ sourceError }} <el-button link type="primary" @click="loadSourceFields()">重试</el-button></div>
              </el-form-item>
              <el-form-item>
                <div class="c-label">输入行范围</div>
                <el-radio-group v-model="form.scope" class="custom-radio-group" aria-label="输入行范围">
                  <el-radio value="n"><span>前</span>
                    <PageStepper :model-value="form.rowCount" label="输入行数" :max="100" :disabled="form.scope !== 'n'" round-to-integer
                      @update:model-value="form.rowCount = $event === '' ? null : $event" /><span class="range-unit">行</span>
                  </el-radio>
                  <el-radio value="selected">选中行</el-radio>
                  <el-radio value="all">全部可见行</el-radio>
                </el-radio-group>
              </el-form-item>
            </template>
            <template v-if="kind === 'search'">
              <el-form-item v-if="form.inputMode !== 'table'"><div class="c-label">短剧关键词</div><el-input v-model="form.keyword" type="textarea" :rows="3" placeholder="请输入短剧关键词，多个关键词用换行或逗号分隔" /></el-form-item>
              <el-form-item><div class="c-label">内容类型</div><el-select v-model="form.contentTypes" multiple clearable placeholder="不限" style="width:100%"><el-option v-for="item in DRAMA_CONTENT_TYPES" :key="item.value" :value="item.value" :label="item.label" /></el-select></el-form-item>
            <el-form-item>
              <div class="c-label">短剧获取范围</div>
              <el-radio-group v-model="form.range" class="custom-radio-group" aria-label="短剧获取范围">
                <el-radio value="pages">
                  <span>前</span>
                  <PageStepper :model-value="form.pages" label="短剧获取页数" :disabled="form.range !== 'pages'" round-to-integer
                    @update:model-value="form.pages = $event === '' ? null : $event" />
                  <span class="range-unit">页</span>
                </el-radio>
                <el-radio value="all">全部短剧</el-radio>
              </el-radio-group>
            </el-form-item>
              <p class="sub-hint">仅写入剧集结果，图文动态不会写入。</p>
            </template>
            <template v-else>
              <el-form-item v-if="form.inputMode !== 'table'"><div class="c-label">剧集ID或整剧分享链接</div><el-input v-model="form.detailInput" type="textarea" :rows="3" placeholder="请输入剧集ID或整剧分享链接，多个输入用换行或逗号分隔" /></el-form-item>
              <p class="sub-hint">{{ kind === 'episodes' ? '每个分集输出一行，包含单集ID与集数；不包含播放或下载地址。' : '每部剧输出一行；分集信息可按需勾选，汇总写入同一文本列。' }}</p>
            </template>
          </section>
          <section class="settings-section settings-section-output" aria-labelledby="drama-output-output">
            <h2 id="drama-output-output" class="settings-section-heading"><span class="settings-step">2</span>输出设置</h2>
            <el-form-item><div class="c-label">输出到表格</div><el-radio-group v-model="form.targetType"><el-radio value="new">新建表格</el-radio><el-radio value="existing">使用现有表格</el-radio></el-radio-group></el-form-item>
            <template v-if="form.targetType === 'existing'">
              <el-form-item><div class="c-label">选择现有表格</div><el-select v-model="form.targetTableId" style="width:100%" @visible-change="value => value && loadTables()"><el-option v-for="table in tableOptions" :key="table.id" :value="table.id" :label="table.name" /></el-select></el-form-item>
              <p v-if="targetLoading" class="sub-hint">正在读取目标表配置…</p>
              <p v-if="targetError" class="sub-hint" role="alert">{{ targetError }} <el-button link type="primary" @click="loadTarget">重新读取配置</el-button></p>
              <p v-if="configSaving" class="sub-hint" role="status">{{ configSavingMessage }}</p>
              <p v-else-if="saveError" class="sub-hint" role="alert">
                {{ saveError }}
                <el-button v-if="outputReady" link type="primary" @click="retrySave">重试保存</el-button>
                <span v-else-if="targetError">请先重新读取配置</span>
              </p>
              <el-form-item><div class="c-label">数据写入方式</div><el-radio-group v-model="form.writeMode" :disabled="!outputReady"><el-radio value="upsert">更新或新增</el-radio><el-radio value="append">始终新增</el-radio></el-radio-group></el-form-item>
            </template>
            <div class="field-selection-content">
              <div class="c-label">输出字段</div>
              <el-checkbox class="select-all-fields" :model-value="allSelected" :indeterminate="partlySelected" :disabled="fieldSelectionLocked" @change="toggleAll">全选</el-checkbox>
              <el-checkbox-group :model-value="selectedKeys" @update:model-value="updateSelectedKeys" class="field-checkbox-group" aria-label="输出字段">
                <el-checkbox v-for="field in platformFields" :key="field.key" :label="field.key" :disabled="fieldSelectionLocked || field.required" class="field-checkbox-item">
                  {{ field.name }}
                </el-checkbox>
              </el-checkbox-group>
            </div>
            <div v-if="form.targetType === 'existing'" class="mapping-accordion">
              <button type="button" class="mapping-accordion-trigger" :aria-expanded="mappingExpanded" @click="mappingExpanded = !mappingExpanded"><span class="ui-disclosure-label">字段映射 <span class="ui-disclosure-meta">（可选）</span></span><span class="mapping-chevron" :class="{ 'is-expanded': mappingExpanded }" /></button>
              <div v-if="mappingExpanded" class="mapping-accordion-body">
                <p class="mapping-note">同名字段将自动写入；不同名时请在下方指定目标列。未映射且没有同名列时，将自动新建同名列。</p>
                <div v-for="{ row, index } in visibleMappings" :key="index" class="mapping-row">
                  <el-select :model-value="row.source_key" :disabled="!outputReady" placeholder="选择输出字段" size="small"
                    @update:model-value="value => updateMapping(index, 'source_key', value)">
                    <el-option v-for="field in sourceOptions(index)" :key="field.key" :label="field.name" :value="field.key" :disabled="field.disabled" />
                  </el-select>
                  <span>→</span>
                  <el-select :model-value="row.target_field_id" :disabled="!outputReady" placeholder="选择目标字段" size="small"
                    @update:model-value="value => updateMapping(index, 'target_field_id', value)">
                    <el-option v-for="field in targetOptions(index)" :key="field.id" :label="field.name" :value="field.id" :disabled="field.disabled" />
                  </el-select>
                  <el-button link type="danger" :disabled="!outputReady" @click="mappings.splice(index, 1)">删除</el-button>
                </div>
                <div class="mapping-actions">
                  <el-button link type="primary" :disabled="!outputReady" @click="addMapping">+ 添加字段映射</el-button>
                </div>
              </div>
            </div>
          </section>
        </el-form>
      </div>
      <div v-if="taskNotice" class="task-notice" role="status">{{ taskNotice }}</div>
      <div class="action-group">
        <el-button class="commit-btn" :class="{ 'is-running': actionState === 'running' || actionState === 'stopping' }" :loading="['submitting', 'stopping', 'clearing'].includes(actionState)" :disabled="['submitting', 'stopping', 'clearing', 'reopen'].includes(actionState) || (props.recoveryOnly && actionState === 'idle')" @click="handleAction">{{ actionText }}</el-button>
        <template v-if="actionState === 'recoverable' && feedback.endPausedAction?.value">
          <el-button class="append-end-write-btn" @click="resumeSavedTask('paused')">结束本次任务</el-button>
          <p class="sub-hint">已写入的数据会保留，未写入的结果将无法继续写入。</p>
        </template>
      </div>
    </div>
    <TaskExecutionResult :result="latestExecutionResult" />

    <TaskFeedback :visible="toastVisible" :text="toastText" :kind="toastType" />
  </div>
</template>

<style scoped>
.sub-page {
  min-height: 100vh;
  background: #fffcfc;
}
.sub-page-header {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 0 8px;
  background: #FFFFFF;
  border-bottom: 1px solid #E5E6EB;
  position: sticky;
  top: 0;
  z-index: 100;
}
.sub-page-back {
  width: 32px;
  height: 32px;
  cursor: pointer;
  color: #4E5969;
  transition: color 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 0;
}
.sub-page-back:hover { color: #A8071A; }
.sub-page-back[aria-disabled="true"] { cursor: not-allowed; color: #86909c; }
.sub-page-back svg {
  width: 100%;
  height: 100%;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.sub-page-title {
  overflow: hidden;
  font-size: 18px;
  font-weight: 600;
  color: #1D2129;
  line-height: 24px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:global(.el-message.is-center.drama-output-back-save-notice) { transform: translateX(-50%); }
.form-card {
  margin: 16px;
  padding: 20px;
  background: #FFFFFF;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
  box-sizing: border-box;
}

.form { display:flex; flex-direction:column; gap:var(--app-space-section); }
.settings-section { display:flex; flex-direction:column; gap:var(--app-space-group); }
.settings-section-heading { display:flex; align-items:center; gap:8px; font-size:16px; font-weight:500; margin:0; }
.settings-step { display:inline-flex; align-items:center; justify-content:center; width:20px; height:20px; border-radius:50%; background:#fff1f2; color:#a8071a; font-size:12px; }
.price-range { display:flex; align-items:center; gap:8px; width:100%; }
.service-options { display:flex; flex-wrap:wrap; gap:0 16px; }
.field-checkbox-group { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px 16px; width:100%; }
.service-options :deep(.el-checkbox),.field-checkbox-item { margin-right:0; height:auto; min-height:30px; }
.select-all-fields { display:flex; width:100%; margin:8px 0; }
.field-selection-content :deep(.el-checkbox) {
  --el-checkbox-input-width:16px;
  --el-checkbox-input-height:16px;
  --el-checkbox-border-radius:4px;
  --el-checkbox-disabled-checked-input-fill:var(--el-checkbox-checked-bg-color);
  --el-checkbox-disabled-checked-input-border-color:var(--el-checkbox-checked-input-border-color);
  --el-checkbox-disabled-checked-icon-color:var(--el-checkbox-checked-icon-color);
}
.field-selection-content :deep(.el-checkbox__input + .el-checkbox__label) { color:#1d2129; font-family:inherit; font-size:var(--app-font-size-body); font-weight:var(--app-font-weight-regular); line-height:22px; }
.custom-radio-group { display:flex; flex-direction:column; align-items:stretch; gap:var(--app-space-control); width:100%; }
.custom-radio-group :deep(.el-radio) { display:flex; align-items:center; flex-wrap:nowrap; height:32px; margin-right:0; }
.custom-radio-group :deep(.el-radio__input) { flex-shrink:0; margin-right:var(--app-space-control); }
.custom-radio-group :deep(.el-radio__inner) { width:16px; height:16px; border-color:#e5e6eb; }
.custom-radio-group :deep(.el-radio__input.is-checked .el-radio__inner) { border:4px solid #a8071a; background:#fff; }
.custom-radio-group :deep(.el-radio__inner::after) { display:none; }
.custom-radio-group :deep(.el-radio__label) { display:flex; align-items:center; padding-left:0; min-width:0; color:#1d2129; font-size:var(--app-font-size-body); font-weight:var(--app-font-weight-regular); line-height:22px; }
.range-unit { margin-left:var(--app-space-control); color:#4e5969; }
.mapping-accordion-trigger { display:flex; align-items:center; justify-content:space-between; width:100%; min-height:32px; padding:0; background:transparent; border:0; color:#1d2129; cursor:pointer; text-align:left; }
.mapping-accordion-body { padding-top:var(--app-space-control); }
.mapping-note { margin:0 0 12px; color:#86909c; font-size:12px; font-weight:400; line-height:18px; }
.mapping-chevron { width:8px; height:8px; margin-right:4px; border-right:1.5px solid #86909c; border-bottom:1.5px solid #86909c; transform:rotate(45deg) translateY(-2px); }
.mapping-chevron.is-expanded { transform:rotate(225deg) translateY(-2px); }
.mapping-row { display:flex; gap:8px; align-items:center; }
.mapping-row + .mapping-row { margin-top:var(--app-space-control); }
.mapping-row :deep(.el-select) { flex:1; min-width:0; }
.mapping-actions { padding-top:var(--app-space-control); }
.c-label { display:block; width:100%; margin-bottom:8px; color:#1d2129; font-size:14px; font-weight:500; line-height:20px; }
.form :deep(.el-form-item) { margin:0; }
.form :deep(.el-input__wrapper),.form :deep(.el-select__wrapper) { min-height:36px; }
.field-checkbox-group :deep(.el-checkbox__label) { white-space:normal; line-height:22px; }
.sub-hint { font-size:12px; color:#8f959e; }
.source-mode-radio { display:flex; flex-wrap:wrap; gap:16px; }
.source-mode-radio :deep(.el-radio) { min-height:28px; margin-right:0; }
.source-error { color:#a8071a; font-size:12px; line-height:18px; }
.action-group { margin-top:var(--app-space-group); }
.task-notice { margin-top:16px; font-size:13px; white-space:pre-wrap; overflow-wrap:anywhere; }
</style>
