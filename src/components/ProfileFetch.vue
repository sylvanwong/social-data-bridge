<script setup>
import { getPendingWriteLimit } from '../utils/taskWriteState.mjs';
import { parseManualUrls } from '../utils/sourceLinks.mjs';
import { readRecordIds, readUniqueSourceLinks } from '../utils/sourceTableRows.mjs';
import TaskFeedback from './TaskFeedback.vue';
import { useTaskFeedback } from '@/composables/useTaskFeedback.mjs';
import { getTaskStoppingText } from '@/utils/taskStopText';
import { createTaskStopConfirmation } from '@/utils/taskStopConfirmation.mjs';
import { createTableConfigSaver, parseTableConfigList } from '@/utils/tableOutputConfig.mjs';
import InputFilterEditor from './InputFilterEditor.vue';
import { cloneInputFilter, prepareInputFilter, filterRecordIds } from '@/utils/inputFilter.mjs';
import { bitable, FieldType } from "@lark-base-open/js-sdk";
import { ElMessage } from "element-plus";
import { computed, ref, onMounted, onUnmounted, watch, nextTick } from "vue";
import request, { API_BASE_URL, FEISHU_API_BASE_URL, FEISHU_API_PATH_PREFIX, LEGACY_FEISHU_API_PATH_PREFIX, buildFeishuApiPath, feishuRequest } from '@/utils/request'
import { useIncrementalTask } from '@/composables/useIncrementalTask'
import { useSocialData, showErrorMsg, PROFILE_FIELD_MAPPING, getDefaultSelectedFieldKeys } from '@/composables/useSocialData'
import { buildProfileTaskResult } from '@/utils/profileTaskResult.mjs'

const props = defineProps({
  api_key: String,
})

const TASK_PLUGIN_TYPE = 'profile_fetch';
const TASK_API_PATH = buildFeishuApiPath('/v1/feishu/schedule/tasks');
const TABLE_CONFIG_API_PATH = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-config');
const TABLE_CONFIGS_API_PATH = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-configs');
const MANUAL_TABLE_BASE_NAME = '社媒数据助手';
const STREAM_TASK_STORAGE_KEY = 'profile_fetch_stream_task_v1';
const STREAM_RESULT_LIMIT = 100;
const TASK_TOAST_SUFFIX = '请勿关闭插件，关闭将中断任务';

const formData = ref({
  mode: 'table',
  targetType: 'new',
  manualUrls: "",
  workFetchRange: { type: 'pages', pages: 1, days: 30, timezone: 'Asia/Shanghai' },
  profileLinkFieldId: '',
  inputFilter: null,
  scope: 'n',
  rowCount: 5,
  targetTableId: '',
  writeMode: 'upsert',
  executionMode: 'immediate',
});
const table_options = ref([]);
const fieldOptions = ref([]);
const FIELD_SELECTION_STORAGE_KEY = 'profile_batch_selected_fields_v1';
const selectedFieldKeys = ref([]);
const tableOutputConfigs = ref({});
const tableFieldOptions = ref([]);
const taskTableFieldOptions = ref([]);
const mainOutputTableId = ref('');
const mainConfigReadId = ref(0);
const taskConfigReadId = ref(0);
const taskOutputTableId = ref('');
const taskOutputLoading = ref(false);
const taskOutputError = ref('');
const taskOutputConfigReady = computed(() => {
  const config = taskDialogForm.value;
  if (config.targetType !== 'existing') return true;
  return !!config.targetTableId && taskOutputTableId.value === config.targetTableId;
});
const fieldReadRequests = new WeakMap();
const tableConfigLoading = ref(false);
const tableConfigsLoaded = ref(false);
const tableConfigApplying = ref(false);
const outputConfigReady = computed(() => tableConfigsLoaded.value && !tableConfigLoading.value && !tableConfigApplying.value && !!mainOutputTableId.value && (formData.value.targetType !== 'existing' || mainOutputTableId.value === formData.value.targetTableId));
const tableConfigSaving = ref(false);
const tableConfigSaves = new Map();
const tableConfigSaveStatus = ref('');
const mappingDraft = ref([]);
const taskMappingDraft = ref([]);
const mappingExpanded = ref(false);
const taskMappingExpanded = ref(false);
const fieldSelectionReady = ref(false);
const feedback = useTaskFeedback();
const { toastVisible, toastText, toastType, toastLoading, taskNotice } = feedback;
const latestProfileResult = ref(null);
const profileRetry = ref(null);
const manualCopyLinks = ref('');
const manualCopyInput = ref(null);
const copyingFailedInputs = ref(false);
const copyFailedProfileLinks = async () => {
  const result = latestProfileResult.value;
  if (copyingFailedInputs.value || !result?.failedItems.length) return;
  const links = result.failedItems.map(item => item.url).join('\n');
  copyingFailedInputs.value = true;
  try {
    await navigator.clipboard.writeText(links);
    if (!componentUnmounted && latestProfileResult.value === result) {
      manualCopyLinks.value = '';
      const count = result.failedItems.length;
      const message = count < result.failed ? `已复制 ${count} 条失败输入` : '已复制失败输入';
      ElMessage({ message, type: 'success' });
    }
  } catch {
    if (componentUnmounted || latestProfileResult.value !== result) return;
    manualCopyLinks.value = links;
    await nextTick();
    if (componentUnmounted || latestProfileResult.value !== result || manualCopyLinks.value !== links
      || !latestProfileResultExpanded.value) return;
    const input = manualCopyInput.value;
    input?.focus({ preventScroll: true });
    input?.select();
    input?.closest('label')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } finally {
    copyingFailedInputs.value = false;
  }
};

const profileResultStatusLabels = {
  running: '执行中', success: '全部成功', completed: '已完成', incomplete: '部分完成', partial: '部分失败', stopped: '已停止', failed: '获取失败', interrupted: '任务中断',
};
const profileResultStatusLabel = result => {
  if (result?.status === 'failed' && result.failed === result.inputCount) return '全部失败';
  return profileResultStatusLabels[result?.status] || '任务结果';
};
// 状态标签颜色与任务提示图标一致：成功绿、部分失败橙、失败红，其余中性灰。
const profileResultTone = result => {
  if (result?.status === 'success') return 'success';
  if (result?.status === 'failed' || result?.status === 'interrupted') return 'error';
  if (['partial', 'incomplete'].includes(result?.status) || (result?.status === 'stopped' && result.failed > 0)) return 'warning';
  return 'neutral';
};
const PROFILE_FAILURE_REASON_LIMIT = 5;
const profileFailureReasonSummary = result => {
  const shown = result.failureReasons.slice(0, PROFILE_FAILURE_REASON_LIMIT)
    .map(({ reason, count }) => `${reason} ${count} 条`).join(' · ');
  const rest = result.failureReasons.length - PROFILE_FAILURE_REASON_LIMIT;
  return rest > 0 ? `${shown} 等 ${result.failureReasons.length} 类` : shown;
};
const profileResultDuration = seconds => {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return minutes ? `${minutes} 分 ${remainder} 秒` : `${seconds} 秒`;
  const parts = [`${Math.floor(minutes / 60)} 小时`];
  if (minutes % 60) parts.push(`${minutes % 60} 分`);
  if (remainder) parts.push(`${remainder} 秒`);
  return parts.join(' ');
};
const formatProfileResultTime = value => {
  if (!value) return '';
  const numeric = Number(value);
  const date = new Date(Number.isFinite(numeric) ? numeric * 1000 : value);
  if (Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${date.toLocaleDateString('zh-CN')} ${time}`;
};

const getDefaultDeadlineDate = () => {
  const date = new Date();
  date.setFullYear(date.getFullYear() + 2);
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getTodayDate = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getCurrentTime = () => {
  const date = new Date();
  const hours = `${date.getHours()}`.padStart(2, '0');
  const minutes = `${date.getMinutes()}`.padStart(2, '0');
  return `${hours}:${minutes}`;
};

const REPEAT_TYPE_OPTIONS = [
  { value: 'none', label: '不重复' },
  { value: 'hourly', label: '每小时重复' },
  { value: 'daily', label: '每天重复' },
  { value: 'weekly', label: '每周重复' },
  { value: 'monthly', label: '每月重复' },
  { value: 'yearly', label: '每年重复' },
  { value: 'workday', label: '周一到周五重复' },
  { value: 'custom', label: '自定义' },
];

const FREQ_UNIT_OPTIONS = [
  { value: 'hour', label: '小时' },
  { value: 'day', label: '天' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' },
];

const FREQ_NUM_OPTIONS = Array.from({ length: 30 }, (_, index) => {
  const value = index + 1;
  return { value, label: `每 ${value}` };
});

const getDefaultTaskDialogForm = () => ({
  personalBaseToken: '',
  enabled: true,
  triggerDate: getTodayDate(),
  triggerTime: getCurrentTime(),
  repeatType: 'none',
  freqNum: 1,
  freqUnit: 'day',
  deadlineType: 'date',
  deadlineDate: getDefaultDeadlineDate(),
  mode: 'table',
  targetType: 'new',
  profileLinkFieldId: '',
  inputFilter: null,
  scope: 'n',
  rowCount: 5,
  manualUrls: '',
  workFetchRange: { type: 'pages', pages: 1, days: 30, timezone: 'Asia/Shanghai' },
  targetTableId: '',
  writeMode: 'upsert',
  selectedFieldKeys: getDefaultSelectedFieldKeys(PROFILE_FIELD_MAPPING),
  sourceTableId: '',
  sourceTableName: '',
  sourceViewId: '',
  sourceViewName: '',
  resolvedTargetTableId: '',
  resolvedTargetTableName: '',
  profileLinkFieldName: '',
  baseId: '',
});

const taskDialogVisible = ref(false);
const taskDialogMode = ref('create');
const taskDialogLoading = ref(false);
const editingTaskId = ref(null);
const taskDialogForm = ref(getDefaultTaskDialogForm());
const taskList = ref([]);
const taskListLoading = ref(false);
const pendingTaskRequests = new Set();
const taskManagerExpanded = ref(false);
const latestProfileResultExpanded = ref(true);
const profileFailuresOpen = ref(true);
watch(latestProfileResult, () => {
  latestProfileResultExpanded.value = true;
  profileFailuresOpen.value = true;
  manualCopyLinks.value = '';
});
const isSubmitting = ref(true);
const hasRecoverableTask = ref(false);
const pausedWriteCount = ref(0);
const clearing = ref(false);
const recoveryRequiresReopen = ref(false);
let componentUnmounted = false;
const isCancelling = ref(false);
const activeProfileTaskId = ref('');

const pages_options = Array.from({ length: 50 }, (_, index) => ({ value: index + 1, label: `前 ${index + 1} 页` }));
const workRangeTypes = [
  { value: 'all', label: '全部作品' },
  { value: 'pages', label: '前' },
  { value: 'days', label: '最近' },
];
const writeModeOptions = [
  { value: 'upsert', label: '更新或新增' },
  { value: 'append', label: '始终新增' },
];

const scopeOptions = [
  { value: 'all', label: '所有行' },
  { value: 'selected', label: '选中行' },
  { value: 'n', label: '前N行' },
];

const getTableName = (list) => {
  const firstItem = list[0];
  return firstItem?.nickname || '社媒数据助手';
};

const normalizeTargetType = (value) => (value === 'existing' ? 'existing' : 'new');

const parseWorkFetchRange = (value) => {
  const range = value && typeof value === 'object' ? value : {};
  const type = range.type === 'all' || range.type === 'days' ? range.type : 'pages';
  return {
    type,
    pages: Math.max(1, Math.min(50, Number(range.pages ?? (type === 'pages' ? range.value : 1)) || 1)),
    days: Math.max(1, Math.min(365, Number(range.days ?? (type === 'days' ? range.value : 30)) || 30)),
    timezone: 'Asia/Shanghai',
  };
};

const normalizeWorkFetchRange = (value) => {
  const range = parseWorkFetchRange(value);
  if (range.type === 'all') return { type: 'all', value: null, timezone: range.timezone };
  return {
    type: range.type,
    value: range.type === 'days' ? range.days : range.pages,
    timezone: range.timezone,
  };
};

const getBaseId = async () => {
  const selection = await bitable.base.getSelection();
  return selection.baseId || '';
};

const getTableConfig = (tableId) => tableOutputConfigs.value[tableId] || {
  write_mode: 'upsert', field_mappings: [], target_table_id: tableId,
};

const applyTableConfig = async (tableId, target = formData.value) => {
  const requestId = ++mainConfigReadId.value;
  mainOutputTableId.value = '';
  if (!tableConfigsLoaded.value) return;
  tableConfigApplying.value = true;
  try {
    const pendingConfig = tableConfigSaves.get(tableId)?.config;
    const config = pendingConfig || getTableConfig(tableId);
    target.writeMode = config.write_mode || 'upsert';
    if (target === formData.value) mappingDraft.value = Array.isArray(config.field_mappings) ? cloneFieldMappings(config.field_mappings) : [];
    mainOutputTableId.value = tableId;
    await loadTargetFieldOptions(tableId);
    if (requestId === mainConfigReadId.value && !pendingConfig) tableConfigSaveStatus.value = '';
  } finally {
    if (requestId === mainConfigReadId.value) tableConfigApplying.value = false;
  }
};

const loadTableOutputConfigs = async ({ throwOnError = false } = {}) => {
  tableConfigsLoaded.value = false;
  if (!props.api_key) return;
  tableConfigLoading.value = true;
  try {
    const baseId = await getBaseId();
    const response = await feishuRequest({
      url: TABLE_CONFIGS_API_PATH,
      method: 'get',
      headers: { authorization: `Bearer ${props.api_key}` },
      params: { plugin_type: TASK_PLUGIN_TYPE, base_id: baseId },
    });
    const data = unwrapApiData(response.data);
    const list = parseTableConfigList(data);
    tableOutputConfigs.value = Object.fromEntries(list.filter(item => item?.target_table_id).map(item => [item.target_table_id, item]));
    tableConfigsLoaded.value = true;
    if (formData.value.targetType === 'existing' && formData.value.targetTableId) {
      await applyTableConfig(formData.value.targetTableId);
    }
  } catch (error) {
    if (throwOnError) throw error;
    console.error('读取目标表配置失败:', error);
    ElMessage({ plain: true, message: error.message || '读取目标表配置失败', type: 'error', duration: 5000 });
  } finally {
    tableConfigLoading.value = false;
  }
};

const loadTargetFieldOptions = async (tableId, targetFields = tableFieldOptions, { throwOnError = false } = {}) => {
  const requestId = Symbol();
  fieldReadRequests.set(targetFields, requestId);
  if (!tableId) { targetFields.value = []; return; }
  try {
    const table = await bitable.base.getTableById(tableId);
    const fields = await table.getFieldMetaList();
    if (fieldReadRequests.get(targetFields) !== requestId) return;
    targetFields.value = fields.map(field => ({ id: field.id, name: field.name, type: field.type }));
    return true;
  } catch (error) {
    if (fieldReadRequests.get(targetFields) !== requestId) return;
    targetFields.value = [];
    console.error('读取目标表字段失败:', error);
    if (throwOnError) throw error;
    return false;
  }
};

const persistTableOutputConfig = createTableConfigSaver(async (config) => {
  tableConfigSaving.value = true;
  tableConfigSaveStatus.value = '保存中';
  try {
    const payload = {
      plugin_type: TASK_PLUGIN_TYPE,
      base_id: await getBaseId(),
      target_table_id: config.targetTableId,
      target_table_name: await getTableNameById(config.targetTableId),
      write_mode: config.writeMode,
      field_mappings: config.fieldMappings,
    };
    const response = await feishuRequest({
      url: TABLE_CONFIG_API_PATH, method: 'put',
      headers: { authorization: `Bearer ${props.api_key}` }, data: payload,
    });
    if (response.data?.sta !== 0) throw new Error(response.data?.msg || '保存输出表配置失败');
    const saved = response.data.data || payload;
    tableOutputConfigs.value = { ...tableOutputConfigs.value, [config.targetTableId]: saved };
    tableConfigSaveStatus.value = '已保存';
    return true;
  } catch (error) {
    tableConfigSaveStatus.value = '保存失败';
    throw error;
  } finally {
    tableConfigSaving.value = false;
  }
});

const saveTableOutputConfig = async (outputConfig = null) => {
  const source = outputConfig || {
    targetType: formData.value.targetType,
    targetTableId: mainOutputTableId.value,
    writeMode: formData.value.writeMode,
    fieldMappings: mappingDraft.value,
    targetFieldOptions: tableFieldOptions.value,
  };
  const targetTableId = source.targetType === 'current'
    ? source.resolvedTargetTableId || mainOutputTableId.value : source.targetTableId;
  if (source.targetType !== 'existing') return true;
  if (outputConfig && taskDialogVisible.value && taskOutputTableId.value !== targetTableId) {
    throw new Error('输出表配置尚未加载完成，请加载完成后再保存');
  }
  if (!targetTableId || (!outputConfig && source.targetType === 'existing' && targetTableId !== formData.value.targetTableId)) {
    throw new Error('输出表配置尚未成功读取，请重新选择目标表后再保存');
  }
  if (!tableConfigsLoaded.value) throw new Error('输出表配置尚未成功读取，请重试加载后再保存');
  const targetFields = source.targetFieldOptions || tableFieldOptions.value;
  const fieldMappings = (source.fieldMappings || []).map(item => ({ ...item }));
  if (fieldMappings.some(item => !item.source_key || !item.target_field_id)) {
    throw new Error('请完成字段映射后再保存');
  }
  const config = {
    targetTableId,
    writeMode: source.writeMode || 'upsert',
    fieldMappings: fieldMappings.map(item => ({
      ...item,
      source_name: PROFILE_FIELD_MAPPING.find(field => field.key === item.source_key)?.name || item.source_name || '',
      target_field_name: targetFields.find(field => field.id === item.target_field_id)?.name || item.target_field_name || '',
      target_field_type: targetFields.find(field => field.id === item.target_field_id)?.type ?? item.target_field_type,
    })),
  };
  const saving = persistTableOutputConfig(config);
  tableConfigSaves.set(targetTableId, { saving, config: { write_mode: config.writeMode, field_mappings: config.fieldMappings } });
  try { return await saving; }
  finally { if (tableConfigSaves.get(targetTableId)?.saving === saving) tableConfigSaves.delete(targetTableId); }
};

const applyTaskTableConfig = async (tableId) => {
  const requestId = ++taskConfigReadId.value;
  const pendingConfig = tableConfigSaves.get(tableId)?.config;
  taskOutputTableId.value = '';
  taskOutputLoading.value = false;
  taskOutputError.value = '';
  if (normalizeTargetType(taskDialogForm.value.targetType) !== 'existing' || !tableId) {
    taskDialogForm.value.writeMode = 'upsert';
    taskMappingDraft.value = [];
    await loadTargetFieldOptions('', taskTableFieldOptions);
    return;
  }
  taskOutputLoading.value = true;
  try {
    const fieldsLoaded = await loadTargetFieldOptions(tableId, taskTableFieldOptions, { throwOnError: true });
    if (requestId !== taskConfigReadId.value) return;
    if (fieldsLoaded === false) throw new Error('读取目标表字段失败');
    if (!tableConfigsLoaded.value) await loadTableOutputConfigs({ throwOnError: true });
    if (requestId !== taskConfigReadId.value) return;
    if (!tableConfigsLoaded.value) throw new Error('读取输出表配置失败');
    const config = tableConfigSaves.get(tableId)?.config || pendingConfig || getTableConfig(tableId);
    taskDialogForm.value.writeMode = config.write_mode || 'upsert';
    taskMappingDraft.value = cloneFieldMappings(config.field_mappings || []);
    taskOutputTableId.value = tableId;
  } catch (error) {
    if (requestId !== taskConfigReadId.value) return;
    taskOutputError.value = error.message || '读取输出表配置失败';
  } finally {
    if (requestId === taskConfigReadId.value) taskOutputLoading.value = false;
  }
};

const handleTaskTargetTypeChange = async () => {
  if (normalizeTargetType(taskDialogForm.value.targetType) !== 'existing') {
    taskDialogForm.value.targetTableId = '';
    await applyTaskTableConfig('');
    return;
  }

  if (table_options.value.length === 0) {
    await loadTableOptions();
  }
  if (taskDialogForm.value.targetTableId) {
    await applyTaskTableConfig(taskDialogForm.value.targetTableId);
  }
};

const handleTaskTargetTableChange = async (tableId) => {
  await applyTaskTableConfig(tableId);
};

const saveMainTableOutputConfig = () => {
  if (!tableConfigsLoaded.value || tableConfigApplying.value || taskDialogVisible.value || !mainOutputTableId.value) return;
  if (formData.value.targetType !== 'existing' || mainOutputTableId.value !== formData.value.targetTableId) return;
  if (mappingDraft.value.some(item => !item.source_key || !item.target_field_id)) return;
  void saveTableOutputConfig().catch(error => console.error('保存输出表配置失败:', error));
};

const getRepeatTypeLabel = (value) => {
  const normalizedValue = value === 'once' ? 'none' : value;
  return REPEAT_TYPE_OPTIONS.find(item => item.value === normalizedValue)?.label || value || '-';
};

const normalizeRepeatType = (value) => (value === 'once' ? 'none' : (value || 'none'));

const getFreqUnitLabel = (value) => FREQ_UNIT_OPTIONS.find(item => item.value === value)?.label || value || '';

const formatDateValue = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const day = `${date.getDate()}`.padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const normalizeTimeValue = (value) => {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 5);

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const hours = `${date.getHours()}`.padStart(2, '0');
  const minutes = `${date.getMinutes()}`.padStart(2, '0');
  return `${hours}:${minutes}`;
};

const {
  loading,
  createAndWriteData,
  validateTableFields,
} = useSocialData(getTableName, props.api_key, PROFILE_FIELD_MAPPING);

let activeStreamTask = null;
const showAttachmentHint = computed(() => {
  const keys = activeProfileTaskId.value ? activeStreamTask?.selectedFieldKeys : selectedFieldKeys.value;
  return !!keys?.includes('cover_attachment');
});

const ensureOption = (optionsRef, option) => {
  if (!option?.id) {
    return;
  }

  if (!optionsRef.value.some(item => item.id === option.id)) {
    optionsRef.value = [...optionsRef.value, option];
  }
};

const syncMainFormToTaskForm = () => {
  if (taskDialogVisible.value) return;
  taskDialogForm.value = {
    ...taskDialogForm.value,
    mode: formData.value.mode,
    targetType: formData.value.targetType,
    profileLinkFieldId: formData.value.profileLinkFieldId,
    inputFilter: cloneInputFilter(formData.value.inputFilter),
    scope: formData.value.scope,
    rowCount: formData.value.rowCount,
    manualUrls: formData.value.manualUrls,
    workFetchRange: { ...formData.value.workFetchRange },
    targetTableId: formData.value.targetTableId,
    writeMode: formData.value.writeMode,
    selectedFieldKeys: [...selectedFieldKeys.value],
  };
};

const getActiveFieldConfigs = (keys = selectedFieldKeys.value) => PROFILE_FIELD_MAPPING.filter(field =>
  keys.includes(field.key)
);

const cloneFieldMappings = (mappings = []) => mappings.map(mapping => ({ ...mapping }));

const allFieldKeys = PROFILE_FIELD_MAPPING.map(field => field.key);
const isAllFieldsSelected = computed(() => allFieldKeys.every(key => selectedFieldKeys.value.includes(key)));
const isFieldsPartiallySelected = computed(() =>
  !isAllFieldsSelected.value && selectedFieldKeys.value.some(key => allFieldKeys.includes(key))
);
const getMappingSourceFields = (index, selectedKeys, mappings = mappingDraft.value) => {
  const usedSourceKeys = new Set(
    mappings
      .filter((item, itemIndex) => itemIndex !== index && item?.source_key)
      .map(item => item.source_key)
  );

  return PROFILE_FIELD_MAPPING
    .filter(field => selectedKeys.includes(field.key))
    .map(field => ({ ...field, disabled: usedSourceKeys.has(field.key) }));
};

const getMappingTargetFields = (index, mappings = mappingDraft.value, fields = tableFieldOptions.value) => {
  const usedTargetFieldIds = new Set(
    mappings
      .filter((item, itemIndex) => itemIndex !== index && item?.target_field_id)
      .map(item => item.target_field_id)
  );

  return fields.map(field => ({
    ...field,
    disabled: usedTargetFieldIds.has(field.id),
  }));
};

const mappingSourceFields = (index) => getMappingSourceFields(index, selectedFieldKeys.value);
const mappingStatus = computed(() => {
  if (!formData.value.targetTableId) return '选择目标表格后可设置';
  const count = mappingDraft.value.filter(item => item.source_key && item.target_field_id).length;
  return count ? `已设置 ${count} 项映射` : '尚未设置自定义映射';
});

const isTaskAllFieldsSelected = computed(() =>
  allFieldKeys.every(key => taskDialogForm.value.selectedFieldKeys.includes(key))
);
const isTaskFieldsPartiallySelected = computed(() =>
  !isTaskAllFieldsSelected.value && taskDialogForm.value.selectedFieldKeys.some(key => allFieldKeys.includes(key))
);
const taskMappingSourceFields = (index) => getMappingSourceFields(index, taskDialogForm.value.selectedFieldKeys, taskMappingDraft.value);
const taskMappingStatus = computed(() => {
  if (!taskDialogForm.value.targetTableId) return '选择目标表格后可设置';
  const count = taskMappingDraft.value.filter(item => item.source_key && item.target_field_id).length;
  return count ? `已设置 ${count} 项映射` : '尚未设置自定义映射';
});

const toggleAllFields = (checked) => {
  selectedFieldKeys.value = checked
    ? [...allFieldKeys]
    : PROFILE_FIELD_MAPPING.filter(field => field.required).map(field => field.key);
};

const toggleAllTaskFields = (checked) => {
  taskDialogForm.value.selectedFieldKeys = checked
    ? [...allFieldKeys]
    : PROFILE_FIELD_MAPPING.filter(field => field.required).map(field => field.key);
};

const loadSelectedFieldKeys = async () => {
  const defaultKeys = getDefaultSelectedFieldKeys(PROFILE_FIELD_MAPPING);

  try {
    const savedValue = await bitable.bridge.getData(FIELD_SELECTION_STORAGE_KEY);

    if (!Array.isArray(savedValue)) {
      selectedFieldKeys.value = defaultKeys;
      return;
    }

    const validKeys = savedValue.filter(key => PROFILE_FIELD_MAPPING.some(field => field.key === key));
    const requiredKeys = PROFILE_FIELD_MAPPING.filter(field => field.required).map(field => field.key);
    const mergedKeys = Array.from(new Set([...validKeys, ...requiredKeys]));
    selectedFieldKeys.value = mergedKeys.length > 0 ? mergedKeys : defaultKeys;
  } catch (error) {
    console.error('读取字段勾选状态失败:', error);
    selectedFieldKeys.value = defaultKeys;
  }
};

const saveSelectedFieldKeys = async (keys) => {
  try {
    const requiredKeys = PROFILE_FIELD_MAPPING.filter(field => field.required).map(field => field.key);
    const nextKeys = Array.from(new Set([...keys, ...requiredKeys]));
    await bitable.bridge.setData(FIELD_SELECTION_STORAGE_KEY, [...nextKeys]);
  } catch (error) {
    console.error('保存字段勾选状态失败:', error);
  }
};

const unwrapApiData = (responseData) => {
  if (responseData?.sta !== undefined) {
    if (responseData.sta !== 0) {
      const error = new Error(responseData.msg || '请求失败');
      error.apiStatus = Number(responseData.sta);
      throw error;
    }
    return responseData.data || {};
  }
  return responseData || {};
};

const showToast = (text, isLoading = true, options = {}) => {
  if (isLoading) feedback.progress(text, { stopping: isCancelling.value });
  else feedback.finish(text, options);
};

const hideToast = () => feedback.hide();
const showCompletionToast = (text, options = {}) => feedback.finish(text, options);

const getStreamProgressText = (taskStatus, streamTask, writingText) => {
  // 进度浮层空间有限，后端原因去掉结尾标点后截到 30 字，完整原因在结果卡片的失败明细中查看。
  const shortProgressReason = value => {
    const chars = [...String(value || '').trim().replace(/[。.！!；;，,\s]+$/u, '')];
    return chars.length > 30 ? `${chars.slice(0, 30).join('')}…` : chars.join('');
  };
  const processed = Number(taskStatus.processed) || 0;
  const total = Number(taskStatus.total) || 0;
  const progress = total > 0 ? `${processed}/${total}` : `${processed}`;
  const { failed: fetchFailed, invalid_url_count: reportedInvalid, input_count: inputCount, scope_warning: scopeWarning } = taskStatus;
  const usesCurrentApi = streamTask.apiPathPrefix === FEISHU_API_PATH_PREFIX;
  const hasFetchCount = Number.isInteger(fetchFailed) && fetchFailed >= 0;
  // 只减页仍保留全部已解析的作者，跳过作者时则不能用总数差推算解析失败数。
  const canInferInvalid = usesCurrentApi && (!scopeWarning || scopeWarning === '积分不足，本次获取页数已减少')
    && Number.isInteger(taskStatus.total) && total >= 0 && Number.isInteger(inputCount) && inputCount >= total;
  let invalid = null;
  if (Number.isInteger(reportedInvalid) && reportedInvalid >= 0) invalid = reportedInvalid;
  else if (canInferInvalid) invalid = inputCount - total;

  if (writingText && !(invalid > 0 || (hasFetchCount && fetchFailed > 0))) return writingText;
  const messages = [writingText || `作者处理进度 ${progress} · 已写入 ${streamTask.writtenCount || 0} 条作品`];
  const failures = [];
  const status = Number(taskStatus.status);
  if (hasFetchCount && (fetchFailed > 0 || !(invalid > 0))) {
    let summary = `获取失败 ${fetchFailed} 条`;
    if (fetchFailed > 0 && (status === 0 || (writingText && usesCurrentApi && status === 1))) {
      const reason = usesCurrentApi && typeof taskStatus.reason === 'string' ? shortProgressReason(taskStatus.reason) : '';
      summary += reason && reason !== '作品获取失败' ? `，最近一次原因：${reason}` : '，暂未返回具体原因';
    }
    failures.push(summary);
  }
  if (invalid > 0) failures.push(`${failures.length ? '另有 ' : ''}${invalid} 条输入未能识别`);
  if (failures.length) messages.push(`${failures.join('。')}。`);
  if (scopeWarning && !writingText) messages.push(scopeWarning);
  messages.push(TASK_TOAST_SUFFIX);
  return messages.join('\n');
};

const getStoppingText = task => getTaskStoppingText(task, '作品');

const showProfileFieldProgress = (message, task) => {
  if (isCancelling.value) {
    showToast(getStoppingText(task ?? activeStreamTask), true);
    return;
  }
  showToast(task?.latestStatus ? getStreamProgressText(task.latestStatus, task, message) : message, true);
};

const profileTaskApiPath = (task, path) => buildFeishuApiPath(path,
  task.apiPathPrefix ?? LEGACY_FEISHU_API_PATH_PREFIX);

const getProfileTaskStatus = async (task) => {
  const response = await feishuRequest({
    url: profileTaskApiPath(task, `/v1/feishu/social/task?task_id=${encodeURIComponent(task.taskId)}`),
    method: 'get',
    baseURL: task.apiBaseUrl ?? API_BASE_URL,
    headers: { authorization: `Bearer ${props.api_key}` },
  });
  const status = unwrapApiData(response.data);
  // A status request sent before cancellation may return after the confirmed terminal state.
  return [1, 2, 3].includes(Number(task.latestStatus?.status)) && Number(status.status) === 0
    ? { ...status, ...task.latestStatus } : status;
};

const profileStopConfirmation = createTaskStopConfirmation({
  getStatus: getProfileTaskStatus,
  isActive: task => !componentUnmounted && !clearing.value && profileStreamTask.getActiveTask() === task,
  onStatus: (_status, task) => showToast(getStoppingText(task), true),
});

const readAvailablePosts = async (streamTask) => {
  const limit = getPendingWriteLimit(streamTask, STREAM_RESULT_LIMIT)
    ?? (streamTask.selectedFieldKeys?.includes('cover_attachment') ? 5 : STREAM_RESULT_LIMIT);
  const response = await feishuRequest({
    url: profileTaskApiPath(streamTask, '/v1/feishu/post/list'),
    method: 'post',
    baseURL: streamTask.apiBaseUrl ?? API_BASE_URL,
    headers: { authorization: `Bearer ${props.api_key}` },
    data: {
      task_id: streamTask.taskId,
      after_id: streamTask.cursor || '',
      limit,
    },
  });
  return response.data;
};

const restoreProfileTask = (task, progressText = '正在恢复未完成的作者作品获取任务...') => {
  latestProfileResult.value = null;
  activeStreamTask = task;
  activeProfileTaskId.value = task.taskId;
  hasRecoverableTask.value = true;
  loading.value = true;
  const status = task.latestStatus;
  isCancelling.value = Number(status?.status) === 3 || status?.status_text === 'cancel_requested' || !!status?.cancel_requested;
  showToast(isCancelling.value ? getStoppingText(task) : progressText, true);
};

const profileStreamTask = useIncrementalTask({
  requestStop: task => cancelProfileTask(task),
  storageKey: STREAM_TASK_STORAGE_KEY,
  operationTimeoutMs: 180000,
  // 后端心跳超过 15 分钟才确认中断，预留下一次轮询时间。
  stallTimeoutMinutes: 16,
  shouldRetryStalledStatusRead: error => {
    // 状态接口将服务内部异常返回为 sta=-101，明确业务失败使用其他状态码。
    if (error.apiStatus !== undefined) return error.apiStatus === -101;
    const status = error.response?.status;
    return status == null || status === 408 || status === 429 || status >= 500;
  },
  isTerminal: status => [1, 2, 3].includes(Number(status.status)),
  getStatus: getProfileTaskStatus,
  getResults: readAvailablePosts,
  writeBatch: async (items, task, controls) => {
    const reconcile = task.pendingWrite ?? !!task.targetTableId;
    task.pendingWrite = reconcile;
    let readyToWrite = false;
    const appendState = task.writeMode === 'append' ? (task.appendState ||= {}) : undefined;
    const result = await createAndWriteData(items, task.targetTableId ? 'stream' : '', task.taskId,
      task.targetTableId || '', task.selectedFieldKeys, {
        stopAfterCurrentBatch: true,
        initializingTableId: task.initializingTableId,
        onTableInitialized: async () => {
          controls.assertActive();
          task.initializingTableId = '';
          await controls.saveProgress();
        },
        attachmentPipeline: true, uploadBatchSize: 5,
        writeMode: task.writeMode || 'upsert', fieldMappings: task.fieldMappings || [],
        upsertCacheKey: task.taskId, reconcile, appendState, assertActive: controls.assertActive,
        assertCanWrite: controls.assertCanWrite,
        onProgress: message => { controls.assertActive(); showProfileFieldProgress(message, task); },
        onBeforeWrite: async () => {
          controls.assertActive();
          task.pendingWrite = true;
          task.pendingWriteCount = items.length;
          await controls.saveProgress();
          controls.assertActive();
          readyToWrite = true;
          showProfileFieldProgress('正在写入本批作品', task);
        },
        onTargetTableReady: async tableId => {
          controls.assertActive();
          task.targetTableId = tableId;
          task.initializingTableId = tableId;
          await controls.saveProgress();
        },
      }).catch(error => {
        const cause = error?.writePaused ? error.cause : error;
        if (!(cause instanceof Error) || cause.stopPolling || cause.requiresReopen) throw error;
        const unwritten = !task.pendingWrite && !task.initializingTableId;
        if (!unwritten && !readyToWrite) throw error;
        const reason = cause.message || '写入表格失败';
        const notice = unwritten ? `${reason}，写入已暂停。`
          : `${reason}，任务已暂停。\n已写入的作品已保留，恢复时会自动核对写入进度。`;
        const paused = new Error(notice, { cause });
        paused.stopPolling = true;
        if (unwritten) paused.unwrittenBatchCount = items.length;
        throw paused;
      });
    task.targetTableId = result?.tableId || task.targetTableId;
    task.pendingWrite = false;
    delete task.pendingWriteCount;
  },
  onProgress: (status, task, phase) => {
    clearing.value = phase === 'clearing';
    if (clearing.value) {
      feedback.progress('正在清理任务进度…');
      return;
    }
    activeStreamTask = task;
    if (Number(status.status) === 3 || status.cancel_requested || status.status_text === 'cancel_requested') isCancelling.value = true;
    showToast(isCancelling.value ? getStoppingText(task) : getStreamProgressText(status, task), true);
  },
  onWriting: (items, task) => showProfileFieldProgress(`正在写入 ${items.length} 条作品`, task),
  onFinish: (status, task) => {
    profileStopConfirmation.stop();
    clearing.value = false;
    loading.value = false; isCancelling.value = false; activeProfileTaskId.value = ''; activeStreamTask = null;
    hasRecoverableTask.value = false; recoveryRequiresReopen.value = false;
    const result = buildProfileTaskResult(status, task);
    const { retry_generation: generation, retryable_count: count } = status;
    profileRetry.value = Number(status.status) === 1 && count > 0 && Number.isInteger(generation) && generation >= 0
      && task.baseId && task.selectedFieldKeys?.length
      ? { generation, requestId: '', task: {
        taskId: task.taskId, baseId: task.baseId, apiBaseUrl: task.apiBaseUrl, apiPathPrefix: task.apiPathPrefix,
        targetTableId: task.targetTableId, selectedFieldKeys: [...task.selectedFieldKeys],
        fieldMappings: cloneFieldMappings(task.fieldMappings), writeMode: task.writeMode,
        cursor: task.cursor, writtenCount: task.writtenCount, executionStartedAt: task.executionStartedAt,
        pendingWrite: false,
      } }
      : null;
    latestProfileResult.value = result;
    const written = `已写入 ${task.writtenCount || 0} 条作品`;
    const stopped = Number(status.status) === 3;
    const failed = ['failed', 'interrupted'].includes(result.status);
    const partial = result.status === 'partial';
    const incomplete = result.status === 'incomplete';
    // 范围缩减或有输入未处理时，不能用“处理完成”掩盖未拿全的结果。
    const scopeWarning = result.skippedCount > 0
      ? result.scopeWarning.replace('部分作者未执行', `${result.skippedCount} 条输入未执行`)
      : result.scopeWarning;
    const incompleteReason = scopeWarning || result.reason || `${result.unprocessedCount} 条输入未完成`;
    // 有失败时浮层不展示范围提醒原文，单独补上可确认的未执行条数。
    const skipped = result.skippedCount > 0 ? `，${result.skippedCount} 条输入未执行` : '';
    // 停止时先说明失败和未执行，再报告已写入数，与部分失败的顺序一致。
    showCompletionToast(stopped ? `任务已停止${result.failed ? `，${result.failed} 条输入失败` : ''}${skipped}，${written}`
      : partial ? `部分失败，${result.failed} 条输入失败${skipped}，${written}`
      : incomplete ? `部分完成，${incompleteReason}，${written}`
      : failed ? (result.reason || (Number(status.status) === 1 ? `${result.failed} 条输入失败${skipped}` : '任务中断')) : `处理完成，${written}`,
      { stopped, failCount: stopped ? result.failed : 0, type: failed ? 'error' : partial || incomplete ? 'warning' : undefined, empty: !task.writtenCount });
  },
  onError: (error, task) => {
    profileStopConfirmation.stop();
    clearing.value = false;
    loading.value = false; isCancelling.value = false; activeProfileTaskId.value = ''; activeStreamTask = null;
    hasRecoverableTask.value = !!task?.taskId || !!error.taskCreated;
    if (hasRecoverableTask.value) latestProfileResult.value = null;
    else if (error.inputFailureResult) latestProfileResult.value = error.inputFailureResult;
    if (error.cause?.requiresReopen) error = error.cause;
    recoveryRequiresReopen.value = !!error.requiresReopen;
    pausedWriteCount.value = task?.taskId && !recoveryRequiresReopen.value
      ? error.unwrittenBatchCount || error.cause?.unwrittenBatchCount || 0 : 0;
    feedback.fail(error, { persist: hasRecoverableTask.value, requiresReopen: recoveryRequiresReopen.value });
  },
});

const stopStreamTask = () => { profileStopConfirmation.stop(); profileStreamTask.stop(); activeStreamTask = null; };
const resumeSavedStreamTask = async (endMissingTarget = false, expectedTask) => {
  if (componentUnmounted || isSubmitting.value || loading.value) return;
  if (recoveryRequiresReopen.value) return;
  if (endMissingTarget === 'paused') {
    if (!feedback.endPausedAction.value) return;
    return feedback.endMissingTargetTask(loading, hasRecoverableTask, recoveryRequiresReopen, undefined, () => { pausedWriteCount.value = 0; }, feedback.endPausedAction);
  }
  if (endMissingTarget && feedback.missingTargetAction?.value) {
    return feedback.endMissingTargetTask(loading, hasRecoverableTask, recoveryRequiresReopen, task => resumeSavedStreamTask(false, task));
  }
  pausedWriteCount.value = 0;
  isSubmitting.value = true;
  loading.value = true;
  let fallbackEndAction = feedback.endPausedAction?.value;
  feedback.begin('正在检查未完成任务…');
  await nextTick();
  try {
    const resumed = await profileStreamTask.resume(task => {
      fallbackEndAction = null;
      return restoreProfileTask(task);
    }, expectedTask, () => { hasRecoverableTask.value = false; });
    if (!componentUnmounted && !resumed) {
      loading.value = false;
      if (hasRecoverableTask.value) feedback.fail('未读取到当前表格的恢复进度，请核对当前多维表格和已写入结果后重试恢复', { persist: true });
      else hideToast();
    }
    return resumed;
  } catch (error) {
    if (componentUnmounted) return;
    hasRecoverableTask.value = true; recoveryRequiresReopen.value = !!error.requiresReopen;
    loading.value = false;
    feedback.fail(error, { persist: true, requiresReopen: recoveryRequiresReopen.value, fallbackEndAction });
  } finally { if (!componentUnmounted) isSubmitting.value = false; }
};

const postProfileTask = async (targetTableId = '', urlText = '', taskConfig = {}) => {
  if (componentUnmounted) return;
  const selectedFields = [...(taskConfig.selectedFieldKeys || selectedFieldKeys.value)];
  const fieldMappings = cloneFieldMappings(taskConfig.fieldMappings || mappingDraft.value);
  const writeMode = taskConfig.writeMode || formData.value.writeMode || 'upsert';
  await profileStreamTask.submit(async () => {
    const response = await feishuRequest({ url: buildFeishuApiPath('/v1/feishu/social/task'), method: 'post',
      headers: { authorization: `Bearer ${props.api_key}` },
      data: {
        url: urlText,
        work_fetch_range: normalizeWorkFetchRange(formData.value.workFetchRange),
        selected_field_keys: selectedFields,
      } });
    if (response.data?.sta !== 0 && response.data?.data?.invalid_items?.length) {
      const error = new Error(response.data.msg);
      const data = response.data.data;
      error.inputFailureResult = buildProfileTaskResult({
        status: 1, ...data, input_count: data.invalid_url_count ?? data.invalid_items.length,
      }, taskConfig);
      throw error;
    }
    const data = unwrapApiData(response.data);
    return { taskId: data.task_id, targetTableId, executionStartedAt: taskConfig.executionStartedAt,
      selectedFieldKeys: selectedFields, fieldMappings, writeMode, pendingWrite: false,
      apiBaseUrl: FEISHU_API_BASE_URL, apiPathPrefix: FEISHU_API_PATH_PREFIX };
  }, task => restoreProfileTask(task, '任务已创建，正在准备获取作者作品…'));
};

const cancelProfileTask = async (savedTask) => {
  const task = savedTask || profileStreamTask.getActiveTask();
  if (!task?.taskId || (!savedTask && (isCancelling.value || clearing.value))) {
    return;
  }

  if (!savedTask) {
    isCancelling.value = true;
    showToast(getStoppingText(task), true);
  }
  try {
    const response = await feishuRequest({
      url: profileTaskApiPath(task, '/v1/feishu/social/task/cancel'),
      method: 'post',
      baseURL: task.apiBaseUrl ?? API_BASE_URL,
      headers: { authorization: `Bearer ${props.api_key}` },
      data: { task_id: task.taskId },
    });
    const data = response.data;
    if (data?.sta !== 0) {
      throw new Error(data?.msg || '停止任务失败');
    }
    if (!savedTask && !componentUnmounted && !clearing.value && profileStreamTask.getActiveTask() === task) {
      profileStopConfirmation.start(task, data.data);
    }
    return data.data;
  } catch (error) {
    if (savedTask) throw error;
    if (profileStreamTask.getActiveTask() !== task || clearing.value) return;
    const status = task.latestStatus;
    isCancelling.value = Number(status?.status) === 3 || status?.status_text === 'cancel_requested' || !!status?.cancel_requested;
    showToast(isCancelling.value ? getStoppingText(task) : `任务继续执行，已写入 ${task.writtenCount || 0} 条作品`, true);
    console.error('停止博主作品获取任务失败:', error);
    showErrorMsg(error.message || '停止任务失败，请稍后重试');
  }
};

const loadTableOptions = async () => {
  try {
    const tableList = await bitable.base.getTableList();
    table_options.value = await Promise.all(
      tableList.map(async (table) => ({
        id: table.id,
        name: await table.getName(),
      }))
    );
  } catch (error) {
    console.error("获取表格列表失败:", error);
    showErrorMsg("获取表格列表失败，请稍后重试");
  }
};

const loadFieldOptions = async ({ silent = false } = {}) => {
  try {
    const savedSource = taskDialogVisible.value && taskDialogMode.value === 'edit'
      ? taskDialogForm.value : null;
    const table = savedSource?.sourceTableId
      ? await bitable.base.getTableById(savedSource.sourceTableId)
      : await bitable.base.getActiveTable();
    const view = savedSource?.sourceViewId
      ? await table.getViewById(savedSource.sourceViewId)
      : await table.getActiveView();
    // 视图字段元数据按列顺序返回，数据表字段列表不保证与视图顺序一致。
    const fieldList = await view.getFieldMetaList();
    const urlFieldList = fieldList.filter(item =>
      item.type === FieldType.Url || item.type === FieldType.Text
    );

    fieldOptions.value = urlFieldList.map(field => ({
      id: field.id,
      name: field.name,
    }));
  } catch (error) {
    console.error('获取字段列表失败:', error);
    fieldOptions.value = [{ id: 'nodata', name: '获取字段列表失败' }];
    if (!silent) {
      showErrorMsg('当前未在数据表页面，无法读取字段信息。请先打开目标数据表，再重试操作。');
    }
  }
};

const handleLinkFieldDropdownVisibleChange = (visible) => {
  if (visible) {
    loadFieldOptions({ silent: true });
  }
};

const getTableNameById = async (tableId) => {
  if (!tableId) return '';

  const matched = table_options.value.find(item => item.id === tableId);
  if (matched) {
    return matched.name;
  }

  const table = await bitable.base.getTableById(tableId);
  return await table.getName();
};

const getFieldNameById = async (tableId, fieldId) => {
  if (!tableId || !fieldId) return '';

  const matched = fieldOptions.value.find(item => item.id === fieldId);
  if (matched) {
    return matched.name;
  }

  const table = await bitable.base.getTableById(tableId);
  const field = await table.getFieldById(fieldId);
  return await field.getName();
};

const validateBaseForm = (config) => {
  if (!props.api_key) {
    showErrorMsg('请输入 API Key');
    return false;
  }

  if (config.mode === 'manual') {
    if (!config.manualUrls || !config.manualUrls.trim()) {
      showErrorMsg('请输入作者主页链接');
      return false;
    }

    const urlList = parseManualUrls(config.manualUrls);
    if (urlList.length === 0) {
      showErrorMsg('请至少输入一个有效的作者主页链接');
      return false;
    }
  } else {
    if (!config.profileLinkFieldId) {
      showErrorMsg('请选择作者主页链接字段');
      return false;
    }

    if (config.profileLinkFieldId === 'nodata') {
      showErrorMsg('未在数据表页面，无法读取字段信息。请先打开目标数据表，再重试操作。');
      return false;
    }
  }

  if (normalizeTargetType(config.targetType) === 'existing' && !config.targetTableId) {
    showErrorMsg('请选择现有表格');
    return false;
  }

  if (getActiveFieldConfigs(config.selectedFieldKeys || selectedFieldKeys.value).length === 0) {
    showErrorMsg('请至少选择一个需要的字段');
    return false;
  }

  return true;
};

const getRecordIdListByScope = (table, scope, rowCount) =>
  readRecordIds(table, scope, rowCount, ElMessage);

const getProfileUrlsByFieldId = (table, recordIds, fieldId) =>
  readUniqueSourceLinks(table, recordIds, fieldId);

const ensureScheduleTableContext = async (config) => {
  if (config.mode !== 'table') {
    return true;
  }

  try {
    if (config.sourceTableId && taskDialogMode.value === 'edit') {
      await bitable.base.getTableById(config.sourceTableId);
    } else {
      await bitable.base.getActiveTable();
    }
    return true;
  } catch (error) {
    console.error('读取定时任务表格上下文失败:', error);
    ElMessage({ plain: true,
      message: config.sourceTableId && taskDialogMode.value === 'edit'
        ? `无法访问任务来源表「${config.sourceTableName || config.sourceTableId}」，请检查该表是否存在及访问权限。`
        : '请先打开目标数据表，再保存定时任务。',
      type: 'error',
      duration: 5000,
    });
    return false;
  }
};

const getCurrentSourceContext = async (profileLinkFieldId, config = {}) => {
  const selection = await bitable.base.getSelection();
  const savedSource = config.sourceTableId && taskDialogMode.value === 'edit' ? config : null;
  const activeTable = savedSource
    ? await bitable.base.getTableById(savedSource.sourceTableId)
    : await bitable.base.getActiveTable();
  const activeView = savedSource?.sourceViewId
    ? await activeTable.getViewById(savedSource.sourceViewId)
    : await activeTable.getActiveView();
  const sourceTableName = await activeTable.getName();
  const sourceViewName = typeof activeView.getName === 'function'
    ? await activeView.getName()
    : '';
  const profileLinkFieldName = await getFieldNameById(activeTable.id, profileLinkFieldId);

  return {
    baseId: selection.baseId || '',
    sourceTableId: activeTable.id || selection.tableId || '',
    sourceTableName,
    sourceViewId: activeView.id || selection.viewId || '',
    sourceViewName,
    profileLinkFieldName,
  };
};

const inputFilterEditor = ref(null);
const taskInputFilterEditor = ref(null);
const validateConfiguredInputFilter = async (config, sourceTable = null, isTaskConfig = false) => {
  if (config.mode !== 'table' || !config.inputFilter) return null;
  const taskConfig = isTaskConfig || config === taskDialogForm.value;
  const editor = taskDialogVisible.value && taskConfig
    ? taskInputFilterEditor.value : inputFilterEditor.value;
  const savedSource = taskConfig && config.sourceTableId
    && taskDialogMode.value === 'edit';
  const table = sourceTable || (savedSource
    ? await bitable.base.getTableById(config.sourceTableId)
    : await bitable.base.getActiveTable());
  if (editor) return editor.validate(table, config.inputFilter);
  return prepareInputFilter(config.inputFilter, await table.getFieldMetaList(), table.id);
};

const buildTaskPayload = async (inputFilter, config = taskDialogForm.value) => {

  if (!validateBaseForm(config)) {
    return null;
  }

  if (!(await ensureScheduleTableContext(config))) {
    return null;
  }

  if (!config.personalBaseToken.trim()) {
    ElMessage({ plain: true, message: '请输入授权码', type: 'warning', duration: 3000 });
    return null;
  }

  if (!config.triggerTime) {
    ElMessage({ plain: true, message: '请选择触发时间', type: 'warning', duration: 3000 });
    return null;
  }

  if (config.repeatType !== 'hourly' && !config.triggerDate) {
    ElMessage({ plain: true, message: '请选择触发日期', type: 'warning', duration: 3000 });
    return null;
  }

  if (config.repeatType === 'custom' && config.deadlineType === 'date' && !config.deadlineDate) {
    ElMessage({ plain: true, message: '请选择截止日期', type: 'warning', duration: 3000 });
    return null;
  }

  if (config.mode === 'table' && config.scope === 'selected') {
    ElMessage({ plain: true, message: '定时任务不支持“选中行”，请改为“所有行”或“前N行”', type: 'warning', duration: 3000 });
    return null;
  }

  const activeFieldConfigs = getActiveFieldConfigs(config.selectedFieldKeys);
  let sourceContext = {
    baseId: '',
    sourceTableId: '',
    sourceTableName: '',
    sourceViewId: '',
    sourceViewName: '',
    profileLinkFieldName: '',
  };
  let resolvedTargetTableId = '';
  let resolvedTargetTableName = '';

  if (config.mode === 'table') {
    sourceContext = await getCurrentSourceContext(config.profileLinkFieldId, config);
    if (normalizeTargetType(config.targetType) === 'existing') {
      resolvedTargetTableId = config.targetTableId;
      resolvedTargetTableName = await getTableNameById(config.targetTableId);
    } else {
      resolvedTargetTableName = getTableName([{ nickname: MANUAL_TABLE_BASE_NAME }]);
    }
  } else if (normalizeTargetType(config.targetType) === 'existing') {
    const selection = await bitable.base.getSelection();
    sourceContext.baseId = selection.baseId || '';
    resolvedTargetTableId = config.targetTableId;
    resolvedTargetTableName = await getTableNameById(config.targetTableId);
  } else {
    const selection = await bitable.base.getSelection();
    sourceContext.baseId = selection.baseId || '';
    resolvedTargetTableName = MANUAL_TABLE_BASE_NAME;
  }

  const snapshot = {
    plugin_type: TASK_PLUGIN_TYPE,
    base_id: sourceContext.baseId,
    mode: config.mode,
    target_type: normalizeTargetType(config.targetType),
    target_table_id: config.targetTableId || '',
    target_table_name: normalizeTargetType(config.targetType) === 'existing' ? resolvedTargetTableName : '',
    resolved_target_table_id: resolvedTargetTableId,
    resolved_target_table_name: resolvedTargetTableName,
    source_table_id: sourceContext.sourceTableId,
    source_table_name: sourceContext.sourceTableName,
    source_view_id: sourceContext.sourceViewId,
    source_view_name: sourceContext.sourceViewName,
    profile_link_field_id: config.profileLinkFieldId || '',
    profile_link_field_name: sourceContext.profileLinkFieldName,
    ...(config.mode === 'table' && inputFilter ? { input_filter: inputFilter } : {}),
    scope: config.scope,
    row_count: Number(config.rowCount) || 5,
    manual_urls: config.manualUrls || '',
    work_fetch_range: normalizeWorkFetchRange(config.workFetchRange),
    selected_field_keys: [...config.selectedFieldKeys],
    output_fields: activeFieldConfigs.map(item => ({
      key: item.key,
      name: item.name,
      type: item.type,
    })),
  };

  const schedule = {
    trigger_date: config.repeatType === 'hourly' ? '' : formatDateValue(config.triggerDate),
    trigger_time: normalizeTimeValue(config.triggerTime),
    repeat_type: config.repeatType,
    freq_num: config.repeatType === 'custom' ? Number(config.freqNum) || 1 : 1,
    freq_unit: config.repeatType === 'custom' ? config.freqUnit : '',
    deadline_type: config.repeatType === 'custom' ? config.deadlineType : '',
    deadline_date: config.repeatType === 'custom' && config.deadlineType === 'date'
      ? formatDateValue(config.deadlineDate)
      : '',
    enabled: !!config.enabled,
  };

  return {
    plugin_type: TASK_PLUGIN_TYPE,
    name: resolvedTargetTableName || MANUAL_TABLE_BASE_NAME,
    personal_base_token: config.personalBaseToken.trim(),
    base_id: sourceContext.baseId,
    schedule,
    snapshot,
  };
};

const submitProfileUrls = async (urlList, targetTableId, executionStartedAt) => {
  if (urlList.length === 0) {
    loading.value = false;
    showCompletionToast('没有可处理的作者主页链接', { empty: true });
    return;
  }

  loading.value = true;
  const urlText = urlList.join('\n');

  try {
    showToast('正在保存作者作品获取配置...', true);
    await saveTableOutputConfig();
    showToast('正在提交作者作品获取任务...', true);
    await postProfileTask(targetTableId, urlText, {
      executionStartedAt,
      fieldMappings: cloneFieldMappings(mappingDraft.value),
      writeMode: formData.value.writeMode,
    });
  } catch (error) {
    loading.value = false;
    throw error;
  }
};

const handleImmediateSubmit = async () => {
  if (hasRecoverableTask.value) return resumeSavedStreamTask();
  if (isSubmitting.value || loading.value) {
    return;
  }

  const executionStartedAt = Date.now();
  isSubmitting.value = true;
  try {
    if (!validateBaseForm({
      ...formData.value,
      selectedFieldKeys: selectedFieldKeys.value,
    })) {
      return;
    }

    loading.value = true;
    feedback.begin(`正在启动作者作品获取...${TASK_TOAST_SUFFIX}`);
    await nextTick();
    showToast(`正在读取作者主页与作品范围...${TASK_TOAST_SUFFIX}`, true);
    const sourceTable = formData.value.mode === 'table' ? await bitable.base.getActiveTable() : null;
    const inputFilter = await validateConfiguredInputFilter(formData.value, sourceTable);
    let urlList = [];
    if (formData.value.mode === 'manual') {
      urlList = parseManualUrls(formData.value.manualUrls);
    } else {
      let recordIdList = await getRecordIdListByScope(sourceTable, formData.value.scope, formData.value.rowCount);
      if (!recordIdList) {
        hideToast();
        loading.value = false;
        return;
      }
      if (inputFilter) {
        showToast(`正在筛选符合条件的记录...${TASK_TOAST_SUFFIX}`, true);
        recordIdList = await filterRecordIds(sourceTable, recordIdList, inputFilter);
        if (!recordIdList.length) {
          showCompletionToast('没有符合筛选条件的数据', { empty: true });
          loading.value = false;
          return;
        }
      }
      showToast(`正在读取作者主页链接...${TASK_TOAST_SUFFIX}`, true);
      urlList = await getProfileUrlsByFieldId(sourceTable, recordIdList, formData.value.profileLinkFieldId);
    }

    if (inputFilter && !urlList.length) {
      showCompletionToast('符合条件的行中没有可用链接', { empty: true });
      loading.value = false;
      return;
    }

    if (normalizeTargetType(formData.value.targetType) === 'existing') {
      if (!tableConfigsLoaded.value) await loadTableOutputConfigs({ throwOnError: true });
      if (mainOutputTableId.value !== formData.value.targetTableId) await applyTableConfig(formData.value.targetTableId);
      const isValid = await validateTableFields(formData.value.targetTableId, selectedFieldKeys.value, {
        throwOnError: true,
        fieldMappings: cloneFieldMappings(mappingDraft.value),
        writeMode: formData.value.writeMode,
        onProgress: showProfileFieldProgress,
      });
      if (isValid) {
        await submitProfileUrls(urlList, formData.value.targetTableId, executionStartedAt);
      } else {
        loading.value = false;
        showCompletionToast('目标字段校验未通过，任务未开始', { type: 'error' });
      }
      return;
    }

    await submitProfileUrls(urlList, '', executionStartedAt);
  } catch (error) {
    console.error('提交博主作品获取任务失败:', error);
    loading.value = false;
    recoveryRequiresReopen.value = !!error.requiresReopen;
    feedback.fail(error, { persist: hasRecoverableTask.value, requiresReopen: recoveryRequiresReopen.value });
  } finally {
    isSubmitting.value = false;
  }
};

const taskActionState = computed(() => {
  if (clearing.value) return 'clearing';
  if (isCancelling.value) return 'stopping';
  if (loading.value && activeProfileTaskId.value) return 'running';
  if (loading.value || isSubmitting.value) return 'submitting';
  if (hasRecoverableTask.value) return 'recoverable';
  return 'idle';
});

const canRetryProfilePages = computed(() => {
  const taskId = profileRetry.value?.task.taskId;
  return !!taskId && taskId === latestProfileResult.value?.taskId && formData.value.executionMode === 'immediate';
});

const resumeFailedProfilePages = async () => {
  if (componentUnmounted || !canRetryProfilePages.value || taskActionState.value !== 'idle') return;
  const retry = profileRetry.value;
  isSubmitting.value = true;
  feedback.begin('正在提交重试…');
  try {
    await profileStreamTask.submit(async () => {
      const { baseId } = await bitable.base.getSelection();
      if (componentUnmounted) throw new Error('页面已关闭');
      if (baseId !== retry.task.baseId) throw new Error('请回到原多维表格后继续');
      retry.requestId ||= globalThis.crypto.randomUUID();
      const response = await feishuRequest({
        url: profileTaskApiPath(retry.task, '/v1/feishu/social/task'),
        method: 'post',
        baseURL: retry.task.apiBaseUrl ?? API_BASE_URL,
        headers: { authorization: `Bearer ${props.api_key}` },
        data: { retry_task_id: retry.task.taskId, retry_generation: retry.generation, retry_request_id: retry.requestId },
      });
      const data = unwrapApiData(response.data);
      if (data.task_id !== retry.task.taskId) throw new Error('续跑任务与原任务不一致，请重试');
      return { ...retry.task, retryGeneration: retry.generation + 1 };
    }, task => restoreProfileTask(task, '正在重试失败输入…'));
  } finally {
    if (!componentUnmounted) isSubmitting.value = false;
  }
};

const handleTaskAction = () => {
  if (taskActionState.value === 'recoverable') return resumeSavedStreamTask(true);
  if (taskActionState.value === 'running') {
    return cancelProfileTask();
  }
  if (taskActionState.value === 'idle') {
    return handleImmediateSubmit();
  }
};

const getTaskDisplayName = (task) => {
  const snapshot = task.snapshot || {};
  return task.name || snapshot.resolved_target_table_name || snapshot.target_table_name || '未命名任务';
};

const getTaskDisplayTitle = (task) => getTaskDisplayName(task);

const buildTaskSummary = (task) => {
  const snapshot = task.snapshot || {};
  const modeText = snapshot.mode === 'manual' ? '手动链接' : '表格字段';
  const targetText = snapshot.target_type === 'existing' ? '写入现有表' : '新建表格';
  const range = snapshot.work_fetch_range;
  const pageText = range?.type === 'days'
    ? `作品范围 最近${range.value}天`
    : range?.type === 'all'
      ? '作品范围 全部作品'
      : range?.value
        ? `作品范围 前${range.value}页`
        : '';
  return [modeText, targetText, pageText].filter(Boolean).join(' · ');
};

const toggleTaskManager = () => {
  taskManagerExpanded.value = !taskManagerExpanded.value;
};

const toggleLatestProfileResult = () => {
  latestProfileResultExpanded.value = !latestProfileResultExpanded.value;
};

const updateTaskInList = (taskId, patch = {}) => {
  taskList.value = taskList.value.map(item => {
    if (item.id !== taskId) {
      return item;
    }

    const nextTask = {
      ...item,
      ...patch,
    };

    if (patch.schedule) {
      nextTask.schedule = {
        ...(item.schedule || {}),
        ...patch.schedule,
      };
    }

    return nextTask;
  });
};

const buildTaskTimeText = (task) => {
  const schedule = task.schedule || {};
  if (schedule.repeat_type === 'custom') {
    const deadlineText = schedule.deadline_type === 'date' && schedule.deadline_date
      ? `，截止 ${schedule.deadline_date}`
      : '，永不结束';
    return `${schedule.trigger_date || '-'} ${schedule.trigger_time || '-'} · 每 ${schedule.freq_num || 1}${getFreqUnitLabel(schedule.freq_unit)}${deadlineText}`;
  }

  if (schedule.repeat_type === 'hourly') {
    return `${schedule.trigger_time || '-'} · ${getRepeatTypeLabel(schedule.repeat_type)}`;
  }

  return `${schedule.trigger_date || '-'} ${schedule.trigger_time || '-'} · ${getRepeatTypeLabel(schedule.repeat_type)}`;
};

const parseTaskList = (data) => {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.list)) return data.list;
  if (Array.isArray(data?.items)) return data.items;
  return [];
};

const loadTaskList = async () => {
  if (!props.api_key) {
    taskList.value = [];
    return;
  }

  const excludedTaskIds = new Set();
  pendingTaskRequests.add(excludedTaskIds);
  taskListLoading.value = true;

  try {
    const selection = await bitable.base.getSelection();
    const response = await feishuRequest({
      url: TASK_API_PATH,
      method: 'get',
      headers: { 'authorization': `Bearer ${props.api_key}` },
      params: {
        plugin_type: TASK_PLUGIN_TYPE,
        base_id: selection.baseId || '',
      },
    });

    const res = response.data;
    if (res.sta !== 0) {
      throw new Error(res.msg || '获取定时任务失败');
    }

    taskList.value = parseTaskList(res.data).filter(task => !excludedTaskIds.has(task.id));
  } catch (error) {
    console.error('获取定时任务失败:', error);
    ElMessage({ plain: true, message: error.message || '获取定时任务失败', type: 'error', duration: 5000 });
    taskList.value = [];
  } finally {
    pendingTaskRequests.delete(excludedTaskIds);
    taskListLoading.value = false;
  }
};

const copyCurrentFormToTaskDialog = async () => {
  taskConfigReadId.value++;
  taskOutputTableId.value = '';
  taskOutputLoading.value = false;
  taskOutputError.value = '';
  fieldReadRequests.delete(taskTableFieldOptions);
  taskDialogForm.value = {
    ...getDefaultTaskDialogForm(),
    mode: formData.value.mode,
    targetType: formData.value.targetType,
    profileLinkFieldId: formData.value.profileLinkFieldId,
    inputFilter: cloneInputFilter(formData.value.inputFilter),
    scope: formData.value.scope,
    rowCount: formData.value.rowCount,
    manualUrls: formData.value.manualUrls,
    workFetchRange: { ...formData.value.workFetchRange },
    targetTableId: formData.value.targetTableId,
    writeMode: formData.value.writeMode,
    selectedFieldKeys: [...selectedFieldKeys.value],
  };
  taskMappingDraft.value = cloneFieldMappings(mappingDraft.value);
  taskTableFieldOptions.value = tableFieldOptions.value.map(field => ({ ...field }));
  taskOutputTableId.value = tableConfigApplying.value ? '' : mainOutputTableId.value;

  if (formData.value.mode === 'table' && formData.value.profileLinkFieldId) {
    try {
      const activeTable = await bitable.base.getActiveTable();
      taskDialogForm.value.sourceTableId = activeTable.id;
      taskDialogForm.value.sourceTableName = await activeTable.getName();
      ensureOption(fieldOptions, {
        id: formData.value.profileLinkFieldId,
        name: await getFieldNameById(activeTable.id, formData.value.profileLinkFieldId),
      });
    } catch (error) {
      console.error('同步当前表格配置失败:', error);
    }
  }

  if (normalizeTargetType(formData.value.targetType) === 'existing' && formData.value.targetTableId) {
    ensureOption(table_options, {
      id: formData.value.targetTableId,
      name: await getTableNameById(formData.value.targetTableId),
    });
  }
};

const prepareInlineScheduleForm = async () => {
  if (formData.value.mode === 'table') {
    await loadFieldOptions({ silent: true });
  }

  if (table_options.value.length === 0) {
    await loadTableOptions();
  }

  if (!taskDialogForm.value.personalBaseToken) {
    await copyCurrentFormToTaskDialog();
  } else {
    syncMainFormToTaskForm();
  }
};

const openEditTaskDialog = async (task) => {
  taskConfigReadId.value++;
  taskOutputTableId.value = '';
  taskOutputLoading.value = false;
  taskOutputError.value = '';
  fieldReadRequests.delete(taskTableFieldOptions);
  const shouldLoadTables = table_options.value.length === 0;

  const snapshot = task.snapshot || {};
  const schedule = task.schedule || {};

  taskDialogMode.value = 'edit';
  editingTaskId.value = task.id;
  taskDialogForm.value = {
    ...getDefaultTaskDialogForm(),
    personalBaseToken: task.personal_base_token || '',
    enabled: task.enabled ?? schedule.enabled ?? true,
    triggerDate: schedule.trigger_date || '',
    triggerTime: schedule.trigger_time || '09:00',
    repeatType: normalizeRepeatType(schedule.repeat_type),
    freqNum: schedule.freq_num || 1,
    freqUnit: schedule.freq_unit || 'day',
    deadlineType: schedule.deadline_type || 'never',
    deadlineDate: schedule.deadline_date || '',
    mode: snapshot.mode || 'table',
    targetType: normalizeTargetType(snapshot.target_type),
    profileLinkFieldId: snapshot.profile_link_field_id || '',
    inputFilter: cloneInputFilter(snapshot.input_filter),
    scope: snapshot.scope || 'n',
    rowCount: snapshot.row_count || 5,
    manualUrls: snapshot.manual_urls || '',
    workFetchRange: parseWorkFetchRange(snapshot.work_fetch_range || (typeof snapshot.pages === 'number'
      ? { type: snapshot.pages === 0 ? 'all' : 'pages', value: snapshot.pages }
      : null)),
    targetTableId: snapshot.target_table_id || '',
    selectedFieldKeys: Array.isArray(snapshot.selected_field_keys) && snapshot.selected_field_keys.length > 0
      ? snapshot.selected_field_keys
      : getDefaultSelectedFieldKeys(PROFILE_FIELD_MAPPING),
    sourceTableId: snapshot.source_table_id || '',
    sourceTableName: snapshot.source_table_name || '',
    sourceViewId: snapshot.source_view_id || '',
    sourceViewName: snapshot.source_view_name || '',
    resolvedTargetTableId: snapshot.resolved_target_table_id || '',
    resolvedTargetTableName: snapshot.resolved_target_table_name || '',
    profileLinkFieldName: snapshot.profile_link_field_name || '',
    baseId: task.base_id || snapshot.base_id || '',
  };

  ensureOption(fieldOptions, {
    id: snapshot.profile_link_field_id || '',
    name: snapshot.profile_link_field_name || '原字段',
  });
  ensureOption(table_options, {
    id: snapshot.target_table_id || '',
    name: snapshot.target_table_name || snapshot.resolved_target_table_name || '原目标表',
  });

  const dialogForm = taskDialogForm.value;
  taskDialogVisible.value = true;
  if (shouldLoadTables) void loadTableOptions();

  if (taskDialogForm.value.targetType === 'existing' && taskDialogForm.value.targetTableId) {
    await applyTaskTableConfig(taskDialogForm.value.targetTableId);
  }

  if (!taskDialogVisible.value || taskDialogForm.value !== dialogForm) return;
  if (dialogForm.mode === 'table') {
    await loadFieldOptions({ silent: true });
  }
};

const saveTask = async () => {
  if (taskDialogLoading.value) return;
  syncMainFormToTaskForm();
  const taskId = editingTaskId.value;
  const form = taskDialogForm.value;
  const inDialog = taskDialogVisible.value;
  taskDialogLoading.value = true;

  try {
    const config = JSON.parse(JSON.stringify(form));
    const targetFieldOptions = JSON.parse(JSON.stringify(inDialog ? taskTableFieldOptions.value : tableFieldOptions.value));
    config.fieldMappings = JSON.parse(JSON.stringify(inDialog ? taskMappingDraft.value : mappingDraft.value));
    if (taskDialogVisible.value && !taskOutputConfigReady.value) {
      throw new Error('输出表配置尚未加载完成，请等待加载完成或点击重试');
    }
    const inputFilter = await validateConfiguredInputFilter(config, null, true);
    const payload = await buildTaskPayload(inputFilter, config);
    if (!payload) {
      return;
    }
    if (taskDialogVisible.value && !taskOutputConfigReady.value) {
      throw new Error('输出表配置尚未加载完成，请等待加载完成或点击重试');
    }
    if (normalizeTargetType(config.targetType) === 'existing') {
      const fieldMappings = cloneFieldMappings(config.fieldMappings);
      const hasIncompleteMapping = fieldMappings.some(item => !item.source_key || !item.target_field_id);
      if (hasIncompleteMapping) {
        ElMessage({ plain: true, message: '请完成字段映射后再保存任务', type: 'warning', duration: 3000 });
        return;
      }
      await saveTableOutputConfig({
        targetType: config.targetType,
        targetTableId: config.targetTableId,
        writeMode: config.writeMode,
        fieldMappings,
        targetFieldOptions,
      });
    }

    const response = await feishuRequest({
      url: taskId ? `${TASK_API_PATH}/${taskId}` : TASK_API_PATH,
      method: taskId ? 'put' : 'post',
      headers: { 'authorization': `Bearer ${props.api_key}` },
      data: payload,
    });

    const res = response.data;
    if (res.sta !== 0) {
      throw new Error(res.msg || '保存定时任务失败');
    }

    ElMessage({ plain: true,
      message: taskId ? '定时任务已更新' : '定时任务已创建',
      type: 'success', duration: 3000 });

    if (taskDialogForm.value === form) {
      taskDialogVisible.value = false;
      taskDialogForm.value = getDefaultTaskDialogForm();
    }
    await loadTaskList();
  } catch (error) {
    console.error('保存定时任务失败:', error);
    ElMessage({ plain: true, message: error.message || '保存定时任务失败', type: 'error', duration: 5000 });
  } finally {
    taskDialogLoading.value = false;
  }
};

const excludeTaskFromPendingRequests = (taskId) => {
  for (const excludedTaskIds of pendingTaskRequests) {
    excludedTaskIds.add(taskId);
  }
};

const deleteTask = async (task) => {
  if (!confirm(`确定删除任务「${getTaskDisplayName(task)}」吗？`)) {
    return;
  }

  try {
    const response = await feishuRequest({
      url: `${TASK_API_PATH}/${task.id}`,
      method: 'delete',
      headers: { 'authorization': `Bearer ${props.api_key}` },
      data: {},
    });

    const res = response.data;
    if (res.sta !== 0) {
      throw new Error(res.msg || '删除定时任务失败');
    }

    excludeTaskFromPendingRequests(task.id);
    ElMessage({ plain: true, message: '定时任务已删除', type: 'success', duration: 3000 });
    await loadTaskList();
  } catch (error) {
    console.error('删除定时任务失败:', error);
    ElMessage({ plain: true, message: error.message || '删除定时任务失败', type: 'error', duration: 5000 });
  }
};

const toggleTaskStatus = async (task) => {
  const excludedTaskIds = new Set();
  pendingTaskRequests.add(excludedTaskIds);
  try {
    const nextEnabled = !(task.enabled ?? task.schedule?.enabled);
    const response = await feishuRequest({
      url: `${TASK_API_PATH}/${task.id}/toggle`,
      method: 'post',
      headers: { 'authorization': `Bearer ${props.api_key}` },
      data: { enabled: nextEnabled },
    });

    const res = response.data;
    if (res.sta !== 0) {
      if (res.sta === -1 && res.msg === '任务不存在') {
        excludeTaskFromPendingRequests(task.id);
        taskList.value = taskList.value.filter(item => item.id !== task.id);
      }
      throw new Error(res.msg || '更新任务状态失败');
    }

    if (excludedTaskIds.has(task.id)) return;

    const returnedTask = res.data?.task || res.data?.item || res.data;
    if (returnedTask && typeof returnedTask === 'object') {
      updateTaskInList(task.id, returnedTask);
    } else {
      updateTaskInList(task.id, {
        enabled: nextEnabled,
        schedule: { enabled: nextEnabled },
      });
    }

    ElMessage({ plain: true, message: '任务状态已更新', type: 'success', duration: 3000 });
  } catch (error) {
    console.error('更新任务状态失败:', error);
    ElMessage({ plain: true, message: error.message || '更新任务状态失败', type: 'error', duration: 5000 });
  } finally {
    pendingTaskRequests.delete(excludedTaskIds);
  }
};

const stepTaskNumber = (delta) => {
  let val = taskDialogForm.value.rowCount || 5;
  val = Math.max(1, Math.min(100, val + delta));
  taskDialogForm.value.rowCount = val;
};

watch(
  () => formData.value.mode,
  (mode) => {
    if (mode === 'table') {
      loadFieldOptions({ silent: false });
    }

    if (normalizeTargetType(formData.value.targetType) === 'existing' && table_options.value.length === 0) {
      loadTableOptions();
    }

    if (formData.value.executionMode === 'schedule') {
      prepareInlineScheduleForm();
    }
  }
);

onMounted(async () => {
  try {
    await loadFieldOptions({ silent: true });
    await Promise.all([loadSelectedFieldKeys(), loadTaskList(), loadTableOutputConfigs()]);
    fieldSelectionReady.value = true;
  } finally {
    if (!componentUnmounted) {
      isSubmitting.value = false;
      await resumeSavedStreamTask();
    }
  }
});

onUnmounted(() => {
  componentUnmounted = true;
  stopStreamTask();
});

watch(selectedFieldKeys, (keys) => {
  if (!fieldSelectionReady.value) {
    return;
  }

  const requiredKeys = PROFILE_FIELD_MAPPING.filter(field => field.required).map(field => field.key);
  const mergedKeys = Array.from(new Set([...keys, ...requiredKeys]));

  if (mergedKeys.length !== keys.length) {
    selectedFieldKeys.value = mergedKeys;
    return;
  }

  saveSelectedFieldKeys(mergedKeys);
}, { deep: true });

watch(
  () => formData.value.targetType,
  async (targetType) => {
    if (normalizeTargetType(targetType) === 'existing' && table_options.value.length === 0) {
      loadTableOptions();
      return;
    }

    if (normalizeTargetType(targetType) !== 'existing') {
      formData.value.targetTableId = '';
      formData.value.writeMode = 'upsert';
      mappingDraft.value = [];
    }

    if (formData.value.executionMode === 'schedule') {
      syncMainFormToTaskForm();
    }
  }
);

watch(
  () => formData.value.targetTableId,
  async (tableId) => {
    if (formData.value.targetType === 'existing' && tableId) {
      await applyTableConfig(tableId);
    }
  }
);

watch(
  [() => formData.value.writeMode, mappingDraft],
  () => saveMainTableOutputConfig(),
  { deep: true, flush: 'sync' }
);

watch(
  () => [
    formData.value.profileLinkFieldId,
    formData.value.scope,
    formData.value.inputFilter,
    formData.value.rowCount,
    formData.value.manualUrls,
    formData.value.workFetchRange,
    formData.value.targetTableId,
    formData.value.executionMode,
  ],
  () => {
    if (formData.value.executionMode === 'schedule') {
      syncMainFormToTaskForm();
    }
  }
);

watch(
  () => formData.value.executionMode,
  async (mode) => {
    if (mode === 'schedule') {
      await prepareInlineScheduleForm();
      await loadTaskList();
    }
  }
);

watch(
  () => taskDialogVisible.value,
  async (visible) => {
    if (!visible) {
      taskConfigReadId.value++;
      taskOutputTableId.value = '';
      taskOutputLoading.value = false;
      taskOutputError.value = '';
      fieldReadRequests.delete(taskTableFieldOptions);
      taskDialogForm.value = getDefaultTaskDialogForm();
      taskDialogMode.value = 'create';
      editingTaskId.value = null;
      taskMappingExpanded.value = false;
      taskMappingDraft.value = [];
      taskTableFieldOptions.value = [];
    }
  }
);

watch(
  () => taskDialogForm.value.repeatType,
  (repeatType) => {
    if (repeatType !== 'custom') {
      taskDialogForm.value.deadlineType = 'date';
      if (!taskDialogForm.value.deadlineDate) {
        taskDialogForm.value.deadlineDate = getDefaultDeadlineDate();
      }
    }
  }
);
</script>

<template>
  <div class="sub-page" :inert="taskDialogLoading ? '' : null">
    <div class="sub-page-header">
      <span class="sub-page-back" @click="$emit('back')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="16" height="16">
          <polyline points="15 18 9 12 15 6"></polyline>
        </svg>
      </span>
      <span class="sub-page-title">获取作者作品</span>
    </div>
    <div class="form-card">
      <div class="execution-config" :inert="taskActionState !== 'idle' ? '' : null" :aria-busy="taskActionState !== 'idle'">
      <div class="section-heading"><span class="section-step">1</span><span>获取设置</span></div>
      <div class="group-label">作者主页链接来源</div>
      <el-radio-group v-model="formData.mode" class="source-mode-radio radio-block">
        <el-radio value="table">从表格选取</el-radio>
        <el-radio value="manual">手动输入</el-radio>
      </el-radio-group>
      <el-form ref="form" class="form" :model="formData" label-position="top">
        <template v-if="formData.mode === 'table'">
          <el-form-item>
            <div slot="label" class="c-label">
              作者主页链接所在字段
            </div>
            <el-select
              v-model="formData.profileLinkFieldId"
              filterable
              placeholder="输入字段名称搜索或选择"
              no-match-text="未找到匹配字段"
              style="width: 100%"
              @visible-change="handleLinkFieldDropdownVisibleChange"
            >
              <el-option v-for="field in fieldOptions" :key="field.id" :label="field.name" :value="field.id" />
            </el-select>
          </el-form-item>

          <el-form-item label="">
            <div slot="label" class="c-label">
              输入行范围
              <el-tooltip effect="dark" placement="top">
                <template #content>选择要执行的数据范围</template>
                <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png"
                  class="help-icon" />
              </el-tooltip>
            </div>
            <el-radio-group v-model="formData.scope" class="custom-radio-group">
              <el-radio v-for="option in scopeOptions" :key="option.value" :value="option.value" class="custom-radio-item">
                <span class="radio-label-text">{{ option.value === 'n' ? '前' : option.label }}</span>
                <div v-if="option.value === 'n'" class="custom-stepper-input">
                  <input
                    type="number"
                    :value="formData.rowCount"
                    @input.stop="formData.rowCount = Math.max(1, Math.min(100, parseInt($event.target.value) || 5))"
                    @click.stop
                    min="1"
                    max="100"
                  />
                  <div class="stepper-buttons">
                    <button
                      type="button"
                      @click.stop="formData.rowCount = Math.min(100, (formData.rowCount || 5) + 1)"
                      :disabled="formData.rowCount >= 100"
                      class="stepper-btn stepper-btn-up"
                    ></button>
                    <button
                      type="button"
                      @click.stop="formData.rowCount = Math.max(1, (formData.rowCount || 5) - 1)"
                      :disabled="formData.rowCount <= 1"
                      class="stepper-btn stepper-btn-down"
                    ></button>
                  </div>
                </div>
                <span v-if="option.value === 'n'" class="range-unit">行</span>
              </el-radio>
            </el-radio-group>
          </el-form-item>
          <InputFilterEditor ref="inputFilterEditor" v-model="formData.inputFilter" />
        </template>

        <template v-else>
          <el-form-item>
            <div slot="label" class="c-label">
              作者主页链接
            </div>
            <el-input v-model="formData.manualUrls" type="textarea" :rows="4" class="c-input" placeholder="请输入作者主页链接，支持批量输入（多个链接请换行或用逗号分隔）" />
          </el-form-item>
        </template>

        <el-form-item label="">
          <div slot="label" class="c-label">作品获取范围</div>
          <el-radio-group v-model="formData.workFetchRange.type" class="custom-radio-group">
            <el-radio v-for="item in workRangeTypes" :key="item.value" :value="item.value" class="custom-radio-item">
              <span class="radio-label-text">{{ item.label }}</span>
              <div v-if="item.value === 'pages'" class="custom-stepper-input range-stepper" :class="{ 'is-disabled': formData.workFetchRange.type !== 'pages' }">
                <input v-model.number="formData.workFetchRange.pages" type="number" min="1" max="50" :disabled="formData.workFetchRange.type !== 'pages'" @click.stop />
                <div class="stepper-buttons">
                  <button type="button" class="stepper-btn stepper-btn-up" :disabled="formData.workFetchRange.type !== 'pages'" @click.stop="formData.workFetchRange.pages = Math.min(50, (formData.workFetchRange.pages || 1) + 1)"></button>
                  <button type="button" class="stepper-btn stepper-btn-down" :disabled="formData.workFetchRange.type !== 'pages'" @click.stop="formData.workFetchRange.pages = Math.max(1, (formData.workFetchRange.pages || 1) - 1)"></button>
                </div>
              </div>
              <span v-if="item.value === 'pages'" class="range-unit">页</span>
              <div v-if="item.value === 'days'" class="custom-stepper-input range-stepper" :class="{ 'is-disabled': formData.workFetchRange.type !== 'days' }">
                <input v-model.number="formData.workFetchRange.days" type="number" min="1" max="365" :disabled="formData.workFetchRange.type !== 'days'" @click.stop />
                <div class="stepper-buttons">
                  <button type="button" class="stepper-btn stepper-btn-up" :disabled="formData.workFetchRange.type !== 'days'" @click.stop="formData.workFetchRange.days = Math.min(365, (formData.workFetchRange.days || 1) + 1)"></button>
                  <button type="button" class="stepper-btn stepper-btn-down" :disabled="formData.workFetchRange.type !== 'days'" @click.stop="formData.workFetchRange.days = Math.max(1, (formData.workFetchRange.days || 1) - 1)"></button>
                </div>
              </div>
              <span v-if="item.value === 'days'" class="range-unit">个自然日发布的作品</span>
            </el-radio>
          </el-radio-group>
        </el-form-item>

        <div class="output-config">
          <div class="section-heading output-heading"><span class="section-step">2</span><span>输出设置</span></div>
          <el-form-item label="">
            <div class="field-stack">
              <div class="c-label">输出到表格</div>
              <el-radio-group v-model="formData.targetType" class="radio-block">
                <el-radio value="new">新建表格</el-radio>
                <el-radio value="existing">使用现有表格</el-radio>
              </el-radio-group>
            </div>
          </el-form-item>
          <el-form-item v-if="formData.targetType === 'existing'" label="">
            <div slot="label" class="c-label">选择现有表格</div>
            <el-select v-model="formData.targetTableId" placeholder="请选择" style="width: 100%">
              <el-option v-for="tl in table_options" :key="tl.id" :label="tl.name" :value="tl.id" />
            </el-select>
          </el-form-item>

          <el-form-item v-if="formData.targetType === 'existing'" label="">
            <div class="c-label">数据写入方式</div>
            <el-radio-group v-model="formData.writeMode" class="radio-block" :disabled="!outputConfigReady">
              <el-radio v-for="item in writeModeOptions" :key="item.value" :value="item.value">
                {{ item.label }}
                <el-tooltip v-if="item.value === 'upsert'" effect="dark" placement="top">
                  <template #content>按作品ID判断是否为同一作品；已存在则更新，不存在则新增。</template>
                  <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png" class="help-icon" />
                </el-tooltip>
              </el-radio>
            </el-radio-group>
          </el-form-item>

          <el-form-item label="">
            <div class="field-selection-content">
              <div class="field-selection-title">
                <div slot="label" class="c-label">输出字段</div>
              </div>
              <el-checkbox
                :model-value="isAllFieldsSelected"
                :indeterminate="isFieldsPartiallySelected"
                class="select-all-fields"
                @change="toggleAllFields"
              >
                全选
              </el-checkbox>
              <el-checkbox-group v-model="selectedFieldKeys" class="field-checkbox-group">
                <el-checkbox
                  v-for="field in PROFILE_FIELD_MAPPING"
                  :key="field.key"
                  :label="field.key"
                  :value="field.key"
                  :disabled="field.required"
                  class="field-checkbox-item"
                >
                  {{ field.name }}
                </el-checkbox>
              </el-checkbox-group>
              <p v-if="showAttachmentHint" class="sub-hint">附件需下载并上传，批量更新较慢。</p>
            </div>
          </el-form-item>

          <div v-if="formData.targetType === 'existing'" class="mapping-accordion">
            <button
              type="button"
              class="mapping-accordion-trigger"
              :aria-expanded="mappingExpanded"
              @click="mappingExpanded = !mappingExpanded"
            >
              <span class="mapping-accordion-label ui-disclosure-label">
                字段映射 <span class="mapping-optional ui-disclosure-meta">（可选）</span>
                <span class="mapping-status ui-disclosure-meta">{{ mappingStatus }}</span>
              </span>
              <span class="mapping-chevron" :class="{ 'is-expanded': mappingExpanded }" aria-hidden="true"></span>
            </button>
            <div v-show="mappingExpanded" class="mapping-accordion-panel">
              <div v-if="tableConfigLoading" class="sub-hint">正在加载表格配置...</div>
              <template v-else-if="formData.targetTableId">
                <p class="mapping-note">同名字段将自动写入；不同名时请在下方指定目标列。未映射且没有同名列时，将自动新建同名列。</p>
                <div v-for="(mapping, index) in mappingDraft" :key="`${mapping.source_key}-${index}`" class="mapping-row">
                  <el-select v-model="mapping.source_key" :disabled="!outputConfigReady" placeholder="选择输出字段" size="small">
                    <el-option v-for="field in mappingSourceFields(index)" :key="field.key" :label="field.name" :value="field.key" :disabled="field.disabled" />
                  </el-select>
                  <span class="mapping-arrow">→</span>
                  <el-select v-model="mapping.target_field_id" :disabled="!outputConfigReady" placeholder="选择目标字段" size="small">
                    <el-option v-for="field in getMappingTargetFields(index)" :key="field.id" :label="field.name" :value="field.id" :disabled="field.disabled" />
                  </el-select>
                  <el-button link type="danger" class="mapping-delete" @click="mappingDraft.splice(index, 1)" :disabled="!outputConfigReady">删除</el-button>
                </div>
                <div class="mapping-actions">
                  <el-button link type="primary" @click="mappingDraft.push({ source_key: '', target_field_id: '' })" :disabled="!outputConfigReady">+ 添加字段映射</el-button>
                </div>
              </template>
              <p v-else class="mapping-empty">选择目标表格后配置字段映射</p>
            </div>
          </div>

          <el-form-item label="">
            <div class="c-label">执行方式</div>
            <el-radio-group v-model="formData.executionMode" class="radio-block">
              <el-radio value="immediate">立即执行</el-radio>
              <el-radio value="schedule">定时任务</el-radio>
            </el-radio-group>
          </el-form-item>
        </div>
      </el-form>

      </div>

      <p v-if="taskNotice" class="sub-hint profile-task-notice">{{ taskNotice }}</p>
      <div v-if="formData.executionMode === 'immediate'" class="action-group">
        <p v-if="taskActionState === 'recoverable' && !feedback.missingTargetAction?.value && pausedWriteCount && !recoveryRequiresReopen" class="sub-hint">本批还有 {{ pausedWriteCount }} 条作品待写入。</p>
        <el-button
          class="commit-btn"
          :class="{ 'is-running': taskActionState === 'running' || taskActionState === 'stopping' }"
          :loading="taskActionState === 'submitting' || taskActionState === 'stopping' || taskActionState === 'clearing'"
          :disabled="taskActionState === 'submitting' || taskActionState === 'stopping' || taskActionState === 'clearing' || recoveryRequiresReopen"
          @click="handleTaskAction"
        >{{ feedback.endingMissingTarget?.value ? '正在结束任务…' : taskActionState === 'clearing' ? '执行中…' : taskActionState === 'submitting' ? '准备中…' : taskActionState === 'stopping' ? '正在停止…' : taskActionState === 'running' ? '停止任务' : recoveryRequiresReopen ? '请重新进入插件恢复' : taskActionState === 'recoverable' ? (feedback.missingTargetAction?.value ? '结束本次任务' : pausedWriteCount ? '继续写入' : '恢复任务') : '立即执行' }}</el-button>
        <template v-if="taskActionState === 'recoverable' && feedback.endPausedAction?.value">
          <el-button class="append-end-write-btn" @click="resumeSavedStreamTask('paused')">结束本次任务</el-button>
          <p class="sub-hint">已写入的数据会保留，未写入的结果将无法继续写入。</p>
        </template>
      </div>

      <div v-else class="schedule-inline-panel">
        <div class="task-dialog-title">定时配置</div>

        <el-form label-position="top">
          <el-form-item>
            <div class="c-label">
              授权码
              <a
                class="label-help-link"
                href="https://congxin.feishu.cn/wiki/IXOJwHG3ZiJLr1knFl7cYbFnntb?from=from_copylink"
                target="_blank"
                rel="noopener noreferrer"
              >
                点击获取授权码
              </a>
            </div>
            <el-input
              v-model="taskDialogForm.personalBaseToken"
              type="password"
              show-password
              placeholder="输入授权码"
            />
          </el-form-item>

          <el-form-item>
            <div class="time-setting-block">
              <div class="c-label">设置触发时间</div>
              <div class="time-setting-grid">
                <el-date-picker
                  v-model="taskDialogForm.triggerDate"
                  type="date"
                  value-format="YYYY-MM-DD"
                  placeholder="选择日期"
                  style="width: 100%"
                  :disabled="taskDialogForm.repeatType === 'hourly'"
                />

                <el-time-picker
                  v-model="taskDialogForm.triggerTime"
                  value-format="HH:mm"
                  format="HH:mm"
                  placeholder="选择时间"
                  style="width: 100%"
                />
              </div>
            </div>
          </el-form-item>

          <div class="schedule-field-row">
            <el-form-item v-if="taskDialogForm.targetType === 'existing'">
              <div class="c-label">重复类型</div>
              <el-select v-model="taskDialogForm.repeatType" style="width: 100%">
                <el-option v-for="item in REPEAT_TYPE_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
              </el-select>
            </el-form-item>
          </div>

          <template v-if="taskDialogForm.repeatType === 'custom'">
            <div class="schedule-custom-grid">
              <el-form-item>
                <div class="time-setting-block">
                  <div class="c-label">重复频率</div>
                  <div class="time-setting-grid">
                    <el-select v-model="taskDialogForm.freqNum" style="width: 100%">
                      <el-option v-for="item in FREQ_NUM_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
                    </el-select>
                    <el-select v-model="taskDialogForm.freqUnit" style="width: 100%">
                      <el-option v-for="item in FREQ_UNIT_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
                    </el-select>
                  </div>
                </div>
              </el-form-item>

              <el-form-item>
                <div class="time-setting-block">
                  <div class="c-label">截止方式</div>
                  <div class="deadline-setting-grid">
                    <label class="deadline-radio-option" :class="{ active: taskDialogForm.deadlineType === 'never' }">
                      <input v-model="taskDialogForm.deadlineType" type="radio" value="never" />
                      <span>永不结束</span>
                    </label>
                    <label class="deadline-radio-option deadline-radio-option--date" :class="{ active: taskDialogForm.deadlineType === 'date' }">
                      <input v-model="taskDialogForm.deadlineType" type="radio" value="date" />
                      <el-date-picker
                        v-model="taskDialogForm.deadlineDate"
                        type="date"
                        value-format="YYYY-MM-DD"
                        placeholder="选择截止日期"
                        style="width: 100%"
                        :disabled="taskDialogForm.deadlineType !== 'date'"
                      />
                    </label>
                  </div>
                </div>
              </el-form-item>
            </div>
          </template>

          <el-form-item class="status-switch-item">
            <div class="c-label">任务状态</div>
            <el-switch v-model="taskDialogForm.enabled" active-text="开启" inactive-text="" />
          </el-form-item>
        </el-form>

        <div class="action-group">
          <el-button color="#a8071a" class="commit-btn" :loading="taskDialogLoading" @click="saveTask">保存定时任务</el-button>
        </div>
      </div>
    </div>

    <div v-if="latestProfileResult" class="task-manager profile-result-manager">
      <div
        class="task-manager-header"
        :class="{ expanded: latestProfileResultExpanded }"
        @click="toggleLatestProfileResult"
      >
        <div class="task-manager-header-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 3h6"></path>
            <path d="M9 3a3 3 0 0 0 6 0"></path>
            <rect x="4" y="5" width="16" height="16" rx="2"></rect>
            <path d="m8 13 2 2 5-5"></path>
          </svg>
          <span>本次执行结果</span>
          <span class="task-count profile-result-status" :class="`is-${profileResultTone(latestProfileResult)}`">{{ profileResultStatusLabel(latestProfileResult) }}</span>
        </div>
        <div class="expand-arrow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </div>
      </div>

      <div class="task-list profile-result-list" :class="{ active: latestProfileResultExpanded }">
        <div>
          <div aria-live="polite">
            <p class="profile-result-count">
              <span class="profile-result-stat">成功 {{ latestProfileResult.succeeded }} 条</span>
              <span class="profile-result-stat"> · <span :class="{ 'profile-result-failed-count': latestProfileResult.failed > 0 }">失败 {{ latestProfileResult.failed }} 条</span></span>
              <span v-if="latestProfileResult.skippedCount > 0" class="profile-result-stat"> · 未执行 {{ latestProfileResult.skippedCount }} 条</span>
              <span v-if="latestProfileResult.unprocessedCount > 0" class="profile-result-stat"> · 未完成 {{ latestProfileResult.unprocessedCount }} 条</span>
            </p>
            <p class="profile-result-info">已写入 {{ latestProfileResult.writtenCount }} 条作品</p>
          </div>
          <p v-if="latestProfileResult.reason" class="profile-result-reason" :class="`is-${profileResultTone(latestProfileResult)}`">{{ latestProfileResult.reason }}</p>
          <p v-if="latestProfileResult.scopeWarning" class="profile-result-scope-warning">{{ latestProfileResult.scopeWarningText || latestProfileResult.scopeWarning }}</p>
          <p v-if="latestProfileResult.rerunHint" class="profile-result-hint">{{ latestProfileResult.rerunHint }}</p>
          <details v-if="latestProfileResult.failedItems.length" class="profile-result-failures" :open="profileFailuresOpen" @toggle="profileFailuresOpen = $event.target.open">
            <summary>
              <span>查看失败输入（{{ latestProfileResult.failedItems.length }}）</span>
              <span class="expand-arrow">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
              </span>
            </summary>
            <p v-if="latestProfileResult.failedItems.length > 1" class="profile-result-reasons">失败原因：{{ profileFailureReasonSummary(latestProfileResult) }}</p>
            <ul>
              <li v-for="(item, index) in latestProfileResult.failedItems.slice(0, 5)" :key="index">
                <span>{{ item.url }}</span>
                <span class="profile-result-failure-reason">{{ item.reason }}</span>
              </li>
            </ul>
            <p v-if="latestProfileResult.failedItems.length > 5">已返回 {{ latestProfileResult.failedItems.length }} 条失败明细，展示前 5 条</p>
            <p v-else-if="latestProfileResult.failedItems.length < latestProfileResult.failed">已返回 {{ latestProfileResult.failedItems.length }} 条失败明细</p>
          </details>
          <p v-else-if="latestProfileResult.failed" class="profile-result-time">本次任务未返回失败输入明细。</p>
          <div v-if="latestProfileResult.failed > 0" class="profile-result-actions">
            <el-button link type="primary" :disabled="!canRetryProfilePages || taskActionState !== 'idle'" @click="resumeFailedProfilePages">重试失败输入</el-button>
            <el-button link type="primary" :disabled="copyingFailedInputs || !latestProfileResult.failedItems.length" @click="copyFailedProfileLinks">复制失败输入</el-button>
          </div>
          <label v-if="manualCopyLinks" class="profile-result-copy-fallback">请手动复制失败输入
            <textarea ref="manualCopyInput" readonly :value="manualCopyLinks" @focus="$event.target.select()" />
          </label>
          <p v-if="canRetryProfilePages" class="profile-result-hint">可重试的输入会从失败页接着获取，已成功的页会保留。</p>
          <p v-if="latestProfileResult.finishedAt" class="profile-result-time profile-result-timing">
            <span v-if="latestProfileResult.executionDurationSeconds != null">执行耗时 {{ profileResultDuration(latestProfileResult.executionDurationSeconds) }}</span>
            <span>结束于 {{ formatProfileResultTime(latestProfileResult.finishedAt) }}</span>
          </p>
        </div>
      </div>
    </div>

    <div class="task-manager">
      <div
        class="task-manager-header"
        :class="{ expanded: taskManagerExpanded }"
        @click="toggleTaskManager"
      >
        <div class="task-manager-header-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="16" y1="13" x2="8" y2="13"></line>
            <line x1="16" y1="17" x2="8" y2="17"></line>
            <polyline points="10 9 9 9 8 9"></polyline>
          </svg>
          <span>定时任务管理</span>
          <span class="task-count">{{ taskList.length }} 个任务</span>
        </div>
        <div class="expand-arrow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </div>
      </div>

      <div class="task-list" :class="{ active: taskManagerExpanded }">
        <div v-if="taskListLoading" class="empty-state">正在加载任务...</div>
        <div v-else-if="taskList.length === 0" class="empty-state">暂无定时任务，点击上方“保存定时任务”创建</div>
        <div v-else>
          <div v-for="task in taskList" :key="task.id" class="task-card">
            <div class="task-card-header">
              <div>
                <div class="task-card-title">{{ getTaskDisplayTitle(task) }}</div>
                <div class="task-card-desc">{{ buildTaskSummary(task) }}</div>
              </div>
            </div>

            <div class="task-card-meta">{{ buildTaskTimeText(task) }}</div>

            <div class="task-card-actions">
              <el-button plain size="small" @click.stop="openEditTaskDialog(task)">编辑</el-button>
              <el-button plain size="small" type="danger" @click.stop="deleteTask(task)">删除</el-button>
              <div class="task-card-switch-wrap" @click.stop>
                <div
                  class="task-card-switch"
                  :class="{ active: task.enabled ?? task.schedule?.enabled }"
                  @click.stop="toggleTaskStatus(task)"
                ></div>
                <span class="task-card-switch-label">{{ (task.enabled ?? task.schedule?.enabled) ? '开启' : '关闭' }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <el-dialog
      v-model="taskDialogVisible"
      :title="taskDialogMode === 'edit' ? '编辑定时任务' : '新建定时任务'"
      width="370px"
      class="schedule-edit-dialog"
      :before-close="done => { if (!taskDialogLoading) done(); }"
      :close-on-click-modal="!taskDialogLoading"
      :close-on-press-escape="!taskDialogLoading"
      :show-close="!taskDialogLoading"
      destroy-on-close
    >
      <div class="task-dialog-scroll" :inert="taskDialogLoading ? '' : null" :aria-busy="taskDialogLoading">
        <div class="task-dialog-section task-dialog-card">
          <div class="section-heading dialog-section-heading"><span class="section-step">1</span><span>获取设置</span></div>
          <el-form label-position="top">
            <template v-if="taskDialogForm.mode === 'table'">
              <el-form-item>
                <div class="c-label">作者主页链接来源</div>
                <el-radio-group v-model="taskDialogForm.mode" class="radio-block">
                  <el-radio value="table">从表格选取</el-radio>
                  <el-radio value="manual">手动输入</el-radio>
                </el-radio-group>
              </el-form-item>

              <el-form-item>
                <div class="c-label">作者主页链接所在字段</div>
                <el-select
                  v-model="taskDialogForm.profileLinkFieldId"
                  filterable
                  placeholder="输入字段名称搜索或选择"
                  no-match-text="未找到匹配字段"
                  style="width: 100%"
                  @visible-change="handleLinkFieldDropdownVisibleChange"
                >
                  <el-option v-for="field in fieldOptions" :key="field.id" :label="field.name" :value="field.id" />
                </el-select>
                <div v-if="taskDialogMode === 'edit' && taskDialogForm.sourceTableId" class="sub-hint">
                  来源表：{{ taskDialogForm.sourceTableName || taskDialogForm.sourceTableId }}<template v-if="taskDialogForm.sourceViewId"> · 视图：{{ taskDialogForm.sourceViewName || taskDialogForm.sourceViewId }}</template>
                </div>
                <div v-else class="sub-hint">创建任务时使用当前表和视图。</div>
              </el-form-item>

              <el-form-item>
                <div class="c-label">输入行范围</div>
                <el-radio-group v-model="taskDialogForm.scope" class="custom-radio-group">
                  <el-radio value="all" class="custom-radio-item">所有行</el-radio>
                  <el-radio value="n" class="custom-radio-item">
                    <span class="radio-label-text">前</span>
                    <div class="custom-stepper-input">
                      <input
                        type="number"
                        :value="taskDialogForm.rowCount"
                        @input.stop="taskDialogForm.rowCount = Math.max(1, Math.min(100, parseInt($event.target.value) || 5))"
                        @click.stop
                        min="1"
                        max="100"
                      />
                      <div class="stepper-buttons">
                        <button
                          type="button"
                          @click.stop="stepTaskNumber(1)"
                          :disabled="taskDialogForm.rowCount >= 100"
                          class="stepper-btn stepper-btn-up"
                        ></button>
                        <button
                          type="button"
                          @click.stop="stepTaskNumber(-1)"
                          :disabled="taskDialogForm.rowCount <= 1"
                          class="stepper-btn stepper-btn-down"
                        ></button>
                      </div>
                    </div>
                    <span class="range-unit">行</span>
                  </el-radio>
                </el-radio-group>
                <div class="sub-hint warning-text">定时任务不支持“选中行”。</div>
              </el-form-item>
              <InputFilterEditor ref="taskInputFilterEditor" v-model="taskDialogForm.inputFilter" :source-table-id="taskDialogForm.sourceTableId" />
            </template>

            <template v-else>
              <el-form-item>
                <div class="c-label">作者主页链接来源</div>
                <el-radio-group v-model="taskDialogForm.mode" class="radio-block">
                  <el-radio value="table">从表格选取</el-radio>
                  <el-radio value="manual">手动输入</el-radio>
                </el-radio-group>
              </el-form-item>

              <el-form-item>
                <div class="c-label">作者主页链接</div>
                <el-input
                  v-model="taskDialogForm.manualUrls"
                  type="textarea"
                  :rows="4"
                  placeholder="请输入作者主页链接，支持批量输入（多个链接请换行或用逗号分隔）"
                />
              </el-form-item>
            </template>

            <el-form-item>
              <div class="c-label">作品获取范围</div>
              <el-radio-group v-model="taskDialogForm.workFetchRange.type" class="custom-radio-group">
                <el-radio v-for="item in workRangeTypes" :key="item.value" :value="item.value" class="custom-radio-item">
                  <span class="radio-label-text">{{ item.label }}</span>
                  <div v-if="item.value === 'pages'" class="custom-stepper-input range-stepper" :class="{ 'is-disabled': taskDialogForm.workFetchRange.type !== 'pages' }">
                    <input v-model.number="taskDialogForm.workFetchRange.pages" type="number" min="1" max="50" :disabled="taskDialogForm.workFetchRange.type !== 'pages'" @click.stop />
                    <div class="stepper-buttons">
                      <button type="button" class="stepper-btn stepper-btn-up" :disabled="taskDialogForm.workFetchRange.type !== 'pages'" @click.stop="taskDialogForm.workFetchRange.pages = Math.min(50, (taskDialogForm.workFetchRange.pages || 1) + 1)"></button>
                      <button type="button" class="stepper-btn stepper-btn-down" :disabled="taskDialogForm.workFetchRange.type !== 'pages'" @click.stop="taskDialogForm.workFetchRange.pages = Math.max(1, (taskDialogForm.workFetchRange.pages || 1) - 1)"></button>
                    </div>
                  </div>
                  <span v-if="item.value === 'pages'" class="range-unit">页</span>
                  <div v-if="item.value === 'days'" class="custom-stepper-input range-stepper" :class="{ 'is-disabled': taskDialogForm.workFetchRange.type !== 'days' }">
                    <input v-model.number="taskDialogForm.workFetchRange.days" type="number" min="1" max="365" :disabled="taskDialogForm.workFetchRange.type !== 'days'" @click.stop />
                    <div class="stepper-buttons">
                      <button type="button" class="stepper-btn stepper-btn-up" :disabled="taskDialogForm.workFetchRange.type !== 'days'" @click.stop="taskDialogForm.workFetchRange.days = Math.min(365, (taskDialogForm.workFetchRange.days || 1) + 1)"></button>
                      <button type="button" class="stepper-btn stepper-btn-down" :disabled="taskDialogForm.workFetchRange.type !== 'days'" @click.stop="taskDialogForm.workFetchRange.days = Math.max(1, (taskDialogForm.workFetchRange.days || 1) - 1)"></button>
                    </div>
                  </div>
                  <span v-if="item.value === 'days'" class="range-unit">个自然日发布的作品</span>
                </el-radio>
              </el-radio-group>
            </el-form-item>

            <div class="section-heading output-heading dialog-section-heading"><span class="section-step">2</span><span>输出设置</span></div>
            <el-form-item>
              <div class="c-label">输出到表格</div>
              <el-radio-group v-model="taskDialogForm.targetType" class="radio-block" @change="handleTaskTargetTypeChange">
                <el-radio value="new">新建表格</el-radio>
                <el-radio value="existing">使用现有表格</el-radio>
              </el-radio-group>
            </el-form-item>

            <el-form-item v-if="taskDialogForm.targetType === 'existing'">
              <div class="c-label">选择现有表格</div>
              <el-select v-model="taskDialogForm.targetTableId" placeholder="请选择" style="width: 100%" @change="handleTaskTargetTableChange">
                <el-option v-for="table in table_options" :key="table.id" :label="table.name" :value="table.id" />
              </el-select>
            </el-form-item>
            <div v-if="taskDialogForm.targetType === 'existing' && (taskOutputLoading || taskOutputError)" class="table-config-feedback sub-hint" role="status" aria-live="polite">
              <template v-if="taskOutputLoading">
                <svg class="table-config-spinner" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="42 16" /></svg>
                <span>正在加载表格配置…</span>
              </template>
              <template v-else>
                <span>{{ taskOutputError }}</span>
                <el-button link type="primary" size="small" @click="applyTaskTableConfig(taskDialogForm.targetTableId)">重试</el-button>
              </template>
            </div>


            <el-form-item v-if="taskDialogForm.targetType === 'existing'">
              <div class="c-label">数据写入方式</div>
              <el-radio-group :disabled="!taskOutputConfigReady" v-model="taskDialogForm.writeMode" class="radio-block">
                <el-radio v-for="item in writeModeOptions" :key="item.value" :value="item.value">
                  {{ item.label }}
                  <el-tooltip v-if="item.value === 'upsert'" effect="dark" placement="top">
                    <template #content>按作品ID判断是否为同一作品；已存在则更新，不存在则新增。</template>
                    <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png" class="help-icon" />
                  </el-tooltip>
                </el-radio>
              </el-radio-group>
            </el-form-item>

            <el-form-item>
              <div class="field-selection-content">
                <div class="field-selection-title"><div class="c-label">输出字段</div></div>
                <el-checkbox
                  :model-value="isTaskAllFieldsSelected"
                  :indeterminate="isTaskFieldsPartiallySelected"
                  class="select-all-fields"
                  @change="toggleAllTaskFields"
                >全选</el-checkbox>
              <el-checkbox-group v-model="taskDialogForm.selectedFieldKeys" class="field-checkbox-group">
                <el-checkbox
                  v-for="field in PROFILE_FIELD_MAPPING"
                  :key="field.key"
                  :label="field.key"
                  :value="field.key"
                  :disabled="field.required"
                  class="field-checkbox-item"
                >
                  {{ field.name }}
                </el-checkbox>
              </el-checkbox-group>
              <p v-if="taskDialogForm.selectedFieldKeys.includes('cover_attachment')" class="sub-hint">附件需下载并上传，批量更新较慢。</p>
              </div>
            </el-form-item>

            <div v-if="taskDialogForm.targetType === 'existing'" class="mapping-accordion dialog-mapping-accordion">
              <button type="button" class="mapping-accordion-trigger" :aria-expanded="taskMappingExpanded" @click="taskMappingExpanded = !taskMappingExpanded">
                <span class="mapping-accordion-label ui-disclosure-label">
                  字段映射 <span class="mapping-optional ui-disclosure-meta">（可选）</span>
                  <span class="mapping-status ui-disclosure-meta">{{ taskMappingStatus }}</span>
                </span>
                <span class="mapping-chevron" :class="{ 'is-expanded': taskMappingExpanded }" aria-hidden="true"></span>
              </button>
              <div v-show="taskMappingExpanded" class="mapping-accordion-panel">
                <template v-if="taskDialogForm.targetTableId">
                  <p class="mapping-note">同名字段将自动写入；不同名时请在下方指定目标列。未映射且没有同名列时，将自动新建同名列。</p>
                  <div v-for="(mapping, index) in taskMappingDraft" :key="`${mapping.source_key}-${index}`" class="mapping-row">
                    <el-select :disabled="!taskOutputConfigReady" v-model="mapping.source_key" placeholder="选择输出字段" size="small">
                      <el-option v-for="field in taskMappingSourceFields(index)" :key="field.key" :label="field.name" :value="field.key" :disabled="field.disabled" />
                    </el-select>
                    <span class="mapping-arrow">→</span>
                    <el-select :disabled="!taskOutputConfigReady" v-model="mapping.target_field_id" placeholder="选择目标字段" size="small">
                      <el-option v-for="field in getMappingTargetFields(index, taskMappingDraft, taskTableFieldOptions)" :key="field.id" :label="field.name" :value="field.id" :disabled="field.disabled" />
                    </el-select>
                    <el-button :disabled="!taskOutputConfigReady" link type="danger" class="mapping-delete" @click="taskMappingDraft.splice(index, 1)">删除</el-button>
                </div>
                  <div class="mapping-actions">
                    <el-button :disabled="!taskOutputConfigReady" link type="primary" @click="taskMappingDraft.push({ source_key: '', target_field_id: '' })">+ 添加字段映射</el-button>
                  </div>
                </template>
                <p v-else class="mapping-empty">选择目标表格后配置字段映射</p>
              </div>
            </div>
          </el-form>
        </div>

        <div class="task-dialog-section task-dialog-card">
          <div class="task-dialog-title">定时配置</div>

          <el-form label-position="top">
            <el-form-item>
              <div class="c-label">
                授权码
                <a
                  class="label-help-link"
                  href="https://congxin.feishu.cn/wiki/IXOJwHG3ZiJLr1knFl7cYbFnntb?from=from_copylink"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  点击获取授权码
                </a>
              </div>
              <el-input
                v-model="taskDialogForm.personalBaseToken"
                type="password"
                show-password
                placeholder="请输入授权码"
              />
            </el-form-item>

            <el-form-item>
              <div class="time-setting-block">
                <div class="c-label">设置触发时间</div>
                <div class="time-setting-grid">
                  <el-date-picker
                    v-model="taskDialogForm.triggerDate"
                    type="date"
                    value-format="YYYY-MM-DD"
                    placeholder="选择日期"
                    style="width: 100%"
                    :disabled="taskDialogForm.repeatType === 'hourly'"
                  />

                  <el-time-picker
                    v-model="taskDialogForm.triggerTime"
                    value-format="HH:mm"
                    format="HH:mm"
                    placeholder="选择时间"
                    style="width: 100%"
                  />
                </div>
              </div>
            </el-form-item>

            <div class="schedule-field-row">
              <el-form-item>
                <div class="c-label">重复类型</div>
                <el-select v-model="taskDialogForm.repeatType" style="width: 100%">
                  <el-option v-for="item in REPEAT_TYPE_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
                </el-select>
              </el-form-item>
            </div>

            <template v-if="taskDialogForm.repeatType === 'custom'">
              <div class="schedule-custom-grid">
                <el-form-item>
                  <div class="time-setting-block">
                    <div class="c-label">重复频率</div>
                    <div class="time-setting-grid">
                      <el-select v-model="taskDialogForm.freqNum" style="width: 100%">
                        <el-option v-for="item in FREQ_NUM_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
                      </el-select>
                      <el-select v-model="taskDialogForm.freqUnit" style="width: 100%">
                        <el-option v-for="item in FREQ_UNIT_OPTIONS" :key="item.value" :label="item.label" :value="item.value" />
                      </el-select>
                    </div>
                  </div>
                </el-form-item>

                <el-form-item>
                  <div class="time-setting-block">
                    <div class="c-label">截止方式</div>
                    <div class="deadline-setting-grid">
                      <label class="deadline-radio-option" :class="{ active: taskDialogForm.deadlineType === 'never' }">
                        <input v-model="taskDialogForm.deadlineType" type="radio" value="never" />
                        <span>永不结束</span>
                      </label>
                      <label class="deadline-radio-option deadline-radio-option--date" :class="{ active: taskDialogForm.deadlineType === 'date' }">
                        <input v-model="taskDialogForm.deadlineType" type="radio" value="date" />
                        <el-date-picker
                          v-model="taskDialogForm.deadlineDate"
                          type="date"
                          value-format="YYYY-MM-DD"
                          placeholder="选择截止日期"
                          style="width: 100%"
                          :disabled="taskDialogForm.deadlineType !== 'date'"
                        />
                      </label>
                    </div>
                  </div>
                </el-form-item>
              </div>
            </template>

            <el-form-item class="status-switch-item">
              <div class="c-label">任务状态</div>
              <el-switch v-model="taskDialogForm.enabled" active-text="开启" inactive-text="" />
            </el-form-item>
          </el-form>
        </div>
      </div>

      <template #footer>
        <div class="dialog-footer">
          <el-button :disabled="taskDialogLoading" @click="taskDialogVisible = false">取消</el-button>
          <el-button color="#a8071a" :loading="taskDialogLoading" :disabled="!taskOutputConfigReady" @click="saveTask">
            {{ taskDialogMode === 'edit' ? '保存修改' : '创建任务' }}
          </el-button>
        </div>
      </template>
    </el-dialog>

    <TaskFeedback class="profile-task-feedback" :visible="toastVisible" :text="toastText" :kind="toastType" />
  </div>
</template>

<style scoped>
.sub-page {
  min-height: 100vh;
  background: #F2F3F5;
  color: #1D2129;
}
.sub-page-header {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  min-height: 48px;
  padding: 0 8px;
  background: #FFFFFF;
  border-bottom: 1px solid #F0F1F3;
}
.sub-page-back {
  width: 20px;
  height: 20px;
  cursor: pointer;
  color: #4E5969;
  transition: color 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 0;
}
.sub-page-back:hover { color: #A8071A; }
.sub-page-back svg {
  width: 100%;
  height: 100%;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.sub-page-title {
  overflow: hidden;
  font-size: var(--app-font-size-page);
  font-weight: var(--app-font-weight-semibold);
  color: #1D2129;
  line-height: 24px;
}
.form-card {
  margin: 16px;
  padding: 20px;
  background: #FFFFFF;
  border: 0;
  border-radius: 8px;
  box-sizing: border-box;
}
.mode-switch {
  display: flex;
  gap: 16px;
  margin: 0 0 16px;
  background: transparent;
  border-radius: 0;
  padding: 0 0 12px;
  border-bottom: 1px solid #F0F1F3;
}
.source-mode-radio {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
  /* padding-bottom: 12px; */
}
.source-mode-radio :deep(.el-radio) {
  margin-right: 0;
}
.source-mode-radio :deep(.el-radio__label) {
  padding-left: 8px;
  color: #1D2129;
  font-size: var(--app-font-size-body);
}
.source-mode-radio :deep(.el-radio__input.is-checked .el-radio__inner) {
  border-color: #A8071A;
  background: #A8071A;
}
.source-mode-radio :deep(.el-radio__input.is-checked + .el-radio__label) {
  color: #1D2129;
}
.mode-tab {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 0 8px;
  font-size: var(--app-font-size-small);
  font-weight: var(--app-font-weight-medium);
  color: #4E5969;
  background: transparent;
  border: none;
  border-radius: 0;
  cursor: pointer;
  transition: all 0.2s ease;
  line-height: 20px;
}
.mode-tab:hover {
  color: #1D2129;
}
.mode-tab.active {
  color: #A8071A;
  box-shadow: inset 0 -2px 0 #A8071A;
}
.section-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 12px;
  color: #1D2129;
  font-size: var(--app-font-size-section);
  font-weight: var(--app-font-weight-medium);
  line-height: 22px;
}
.group-label {
  margin-bottom: 8px;
  color: #4E5969;
  font-size: var(--app-font-size-body);
  line-height: 20px;
}
.section-step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #A8071A;
  background: #FFF1F2;
  font-size: var(--app-font-size-caption);
  font-weight: var(--app-font-weight-semibold);
}
.output-heading {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid #F0F1F3;
}
.form :deep(.el-form-item__label) {
  font-size: var(--app-font-size-body);
  color: #1d2129;
  margin-bottom: 8px;
}
.form :deep(.el-form-item__content) {
  font-size: var(--app-font-size-body);
}
.form :deep(.el-form-item) {
  margin-bottom: 16px;
}
.form :deep(.el-input__wrapper),
.form :deep(.el-select__wrapper),
.form :deep(.el-textarea__inner) {
  min-height: 36px;
  border-radius: 6px;
  box-shadow: 0 0 0 1px #E5E6EB inset;
}
.form :deep(.el-input-number) {
  height: 32px;
}
.form :deep(.el-input-number .el-input__wrapper) {
  min-height: 32px;
}

.commit-btn { margin-top: 0; }
.action-group {
  margin-top: 8px;
}
.profile-progress {
  text-align: center;
  font-size: var(--app-font-size-body);
  color: #1D2129;
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}
.profile-progress-check {
  color: #67c23a;
  font-weight: bold;
  font-size: var(--app-font-size-section);
}
.c-label {
  display: flex;
  align-items: center;
}
.help-icon {
  width: 16px;
  height: 16px;
  margin-left: 4px;
}
.field-stack {
  width: 100%;
}
.radio-block {
  width: 100%;
}
.custom-radio-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
}

.custom-radio-group :deep(.el-radio) {
  margin-right: 0;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  width: 100%;
}

.custom-radio-group :deep(.el-radio__input) {
  margin-right: 8px;
  flex-shrink: 0;
}

.custom-radio-group :deep(.el-radio__inner) {
  width: 16px;
  height: 16px;
  border-color: #E5E6EB;
  background: #FFFFFF;
  transition: all 0.2s;
}

.custom-radio-group :deep(.el-radio:hover .el-radio__inner) {
  border-color: #86909C;
}

.custom-radio-group :deep(.el-radio__input.is-checked .el-radio__inner) {
  border-color: #A8071A;
  background: #FFFFFF;
  border-width: 4px;
}

.custom-radio-group :deep(.el-radio__inner::after) {
  display: none;
}

.custom-radio-group :deep(.el-radio__label) {
  font-size: var(--app-font-size-body);
  color: #1D2129;
  line-height: 22px;
  padding-left: 0;
  display: flex;
  align-items: center;
  width: 100%;
}

.radio-label-text {
  flex-shrink: 0;
}

.custom-radio-group .custom-stepper-input,
.custom-radio-group .range-stepper {
  margin-left: 8px;
}

.custom-stepper-input {
  display: flex;
  align-items: center;
  height: 32px;
  width: 80px;
  margin-left: auto;
  background: #FFFFFF;
  border: 1px solid #E5E6EB;
  border-radius: 6px;
  overflow: hidden;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.range-stepper {
  margin-left: auto;
}
.range-stepper.is-disabled {
  background: #F2F3F5;
  border-color: #E5E6EB;
}
.range-stepper.is-disabled input {
  color: #86909C;
}
.range-unit {
  margin-left: 8px;
  color: #4E5969;
  font-size: var(--app-font-size-body);
  white-space: nowrap;
}

.custom-stepper-input:hover {
  border-color: #86909C;
}

.custom-stepper-input:focus-within {
  border-color: #A8071A;
  box-shadow: 0 0 0 3px rgba(168, 7, 26, 0.2);
}

.custom-stepper-input input {
  flex: 1;
  height: 100%;
  width: 44px;
  padding: 0 8px;
  font-size: var(--app-font-size-body);
  color: #1D2129;
  border: none;
  outline: none;
  background: transparent;
  text-align: center;
  font-family: inherit;
  line-height: 30px;
  -moz-appearance: textfield;
}

.custom-stepper-input input::-webkit-outer-spin-button,
.custom-stepper-input input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.stepper-buttons {
  display: flex;
  flex-direction: column;
  width: 28px;
  height: 100%;
  border-left: 1px solid #E5E6EB;
  flex-shrink: 0;
  background: #F2F3F5;
}

.stepper-btn {
  flex: 1;
  width: 100%;
  border: none;
  background: transparent;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  transition: all 0.15s ease;
  position: relative;
}

.stepper-btn-up {
  border-bottom: 1px solid #E5E6EB;
}

.stepper-btn::before {
  content: '';
  width: 0;
  height: 0;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
  transition: border-color 0.15s;
}

.stepper-btn-up::before {
  border-bottom: 4px solid #86909C;
}

.stepper-btn-down::before {
  border-top: 4px solid #86909C;
}

.stepper-btn:not(:disabled):hover {
  background: #FFF0F2;
}

.stepper-btn-up:not(:disabled):hover::before {
  border-bottom-color: #A8071A;
}

.stepper-btn-down:not(:disabled):hover::before {
  border-top-color: #A8071A;
}

.stepper-btn:not(:disabled):active {
  background: #FFB3BB;
}

.stepper-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.field-selection-content {
  display: block;
  width: 100%;
}

.field-checkbox-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  width: 100%;
}

.field-selection-title {
  margin-bottom: 8px;
}

.field-selection-title .c-label {
  margin-bottom: 0;
}

.select-all-fields {
  margin-right: 0;
  margin-bottom: 8px;
}

.field-checkbox-item {
  margin-right: 0;
}

.field-checkbox-group :deep(.el-checkbox) {
  margin-right: 0;
  align-items: center;
}

.field-checkbox-group :deep(.el-checkbox__label) {
  padding-left: 8px;
  color: #1D2129;
  line-height: 22px;
}

.field-checkbox-group :deep(.el-checkbox__inner) {
  width: 16px;
  height: 16px;
  border-radius: 4px;
  border-color: #E5E6EB;
}

.field-checkbox-group :deep(.el-checkbox:hover .el-checkbox__inner) {
  border-color: #86909C;
}

.field-checkbox-group :deep(.el-checkbox__input.is-checked .el-checkbox__inner) {
  background: #A8071A;
  border-color: #A8071A;
}

.field-checkbox-group :deep(.el-checkbox__input.is-disabled.is-checked .el-checkbox__inner) {
  background: #F7F8FA;
  border-color: #E5E6EB;
}

.field-checkbox-group :deep(.el-checkbox__input.is-disabled.is-checked .el-checkbox__inner::after) {
  border-color: #C9CDD4;
}

.field-checkbox-group :deep(.el-checkbox__input.is-disabled + .el-checkbox__label) {
  color: #C9CDD4;
}

.field-checkbox-group :deep(.el-checkbox__input.is-checked + .el-checkbox__label) {
  color: #1D2129;
}

.schedule-inline-panel {
  margin-top: 12px;
  padding-top: 16px;
  border-top: 1px solid #E5E6EB;
}
.mapping-accordion {
  margin: 12px 0 16px;
  border-top: 1px solid #F0F1F3;
  border-bottom: 1px solid #F0F1F3;
}
.mapping-accordion-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 48px;
  padding: 12px 0;
  color: #1D2129;
  background: transparent;
  border: 0;
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.mapping-accordion-label {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px;
}
.mapping-optional,
.mapping-status {
  color: #86909C;
  font-size: var(--app-font-size-caption);
  font-weight: var(--app-font-weight-regular);
}
.mapping-chevron {
  width: 8px;
  height: 8px;
  margin-right: 4px;
  border-right: 1.5px solid #86909C;
  border-bottom: 1.5px solid #86909C;
  transform: rotate(45deg) translateY(-2px);
  transition: transform 0.2s ease;
}
.mapping-chevron.is-expanded {
  transform: rotate(225deg) translateY(-2px);
}
.mapping-accordion-panel {
  padding: 0 0 12px;
}
.mapping-note,
.mapping-empty {
  margin: 0 0 12px;
  color: #86909C;
  font-size: var(--app-font-size-caption);
  line-height: 18px;
}
.mapping-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 12px minmax(0, 1fr) auto;
  gap: 4px;
  align-items: center;
  min-height: 44px;
  border-top: 1px solid #F0F1F3;
}
.mapping-arrow {
  color: #86909C;
  text-align: center;
}
.mapping-delete {
  min-width: 28px;
  padding: 4px;
}
.mapping-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
}
.mapping-actions :deep(.el-button) {
  margin-left: 0;
}
.task-dialog-title {
  font-size: var(--app-font-size-emphasis);
  font-weight: var(--app-font-weight-semibold);
  color: #1D2129;
  margin-bottom: 12px;
}

.label-help-link {
  margin-left: auto;
  font-size: var(--app-font-size-caption);
  color: #A8071A;
  text-decoration: none;
}

.time-setting-block {
  width: 100%;
}

.time-setting-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  width: 100%;
}

.deadline-setting-grid {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  width: 100%;
}

.schedule-field-row,
.schedule-custom-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}

.schedule-field-row :deep(.el-form-item),
.schedule-custom-grid :deep(.el-form-item) {
  margin-bottom: 16px;
}

.schedule-custom-grid .time-setting-grid,
.schedule-custom-grid .deadline-setting-grid {
  margin-top: 0;
}

.deadline-radio-option {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  width: auto;
  flex: 0 0 auto;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  cursor: pointer;
  transition: color 0.2s ease;
  color: #1D2129;
}

.deadline-radio-option.active {
  color: #A8071A;
}

.deadline-radio-option input[type="radio"] {
  margin: 0;
  accent-color: #A8071A;
  flex-shrink: 0;
}

.deadline-radio-option--date {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  align-items: center;
  column-gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.deadline-radio-option--date :deep(.el-date-editor) {
  width: 100%;
}

.status-switch-item :deep(.el-form-item__content) {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.task-manager {
  margin: 0 16px 16px;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
  background: #FFFFFF;
  overflow: hidden;
}

.task-manager-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px;
  cursor: pointer;
}

.task-manager-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #1D2129;
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
}

.task-manager-header-left svg,
.expand-arrow svg {
  width: 16px;
  height: 16px;
}

.task-count {
  font-size: var(--app-font-size-caption);
  color: #86909C;
  font-weight: var(--app-font-weight-regular);
}

.expand-arrow {
  color: #86909C;
  transition: transform 0.2s ease;
}

.task-manager-header.expanded .expand-arrow,
.profile-result-failures[open] > summary .expand-arrow {
  transform: rotate(180deg);
}

.task-list {
  max-height: 0;
  overflow: hidden;
  transition: max-height 0.25s ease;
  border-top: 1px solid transparent;
}

.task-list.active {
  max-height: 1200px;
  border-top-color: #E5E6EB;
}

.task-list > div {
  padding: 16px;
}

.empty-state {
  color: #86909C;
  font-size: var(--app-font-size-small);
  text-align: center;
}

.task-card {
  padding: 16px;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
}

.task-card + .task-card {
  margin-top: 12px;
}

.task-card-title {
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-semibold);
  color: #1D2129;
}

.task-card-desc,
.task-card-meta {
  margin-top: 8px;
  font-size: var(--app-font-size-caption);
  color: #86909C;
  line-height: 1.5;
}

.task-card-actions {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.task-card-switch-wrap {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.task-card-switch {
  width: 36px;
  height: 20px;
  border-radius: 999px;
  background: #C9CDD4;
  position: relative;
  cursor: pointer;
  transition: background 0.2s ease;
}

.task-card-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #FFFFFF;
  transition: transform 0.2s ease;
}

.task-card-switch.active {
  background: #A8071A;
}

.task-card-switch.active::after {
  transform: translateX(16px);
}

.task-card-switch-label {
  font-size: var(--app-font-size-caption);
  color: #4E5969;
}

.task-dialog-scroll {
  max-height: 70vh;
  overflow-y: auto;
}

.task-dialog-section + .task-dialog-section {
  margin-top: 12px;
}

.task-dialog-card {
  padding: 0;
}

.dialog-section-heading {
  margin-top: 0;
}

.task-dialog-card :deep(.el-form-item) {
  margin-bottom: 16px;
}

.task-dialog-card :deep(.el-radio) {
  margin-right: 20px;
}

.task-dialog-card :deep(.el-radio:last-child) {
  margin-right: 0;
}

.task-dialog-card :deep(.custom-radio-group .el-radio) {
  margin-right: 0;
}

.dialog-mapping-accordion {
  margin-top: -4px;
}

.dialog-mode-switch {
  margin-bottom: 16px;
}

.sub-hint {
  margin-top: 8px;
  font-size: var(--app-font-size-caption);
  line-height: 1.5;
  color: #86909C;
}

.profile-task-notice {
  white-space: pre-line;
}

.warning-text {
  color: #A8071A;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 640px) {
  .deadline-setting-grid {
    flex-wrap: wrap;
  }

  .task-card-switch-wrap {
    margin-left: 0;
  }
}
.sub-page { font-family: var(--app-font-family); }
.profile-result-list > div { background: #fff; }
.profile-result-status { color: #646A73; }
.profile-result-status.is-success { color: #087A32; }
.profile-result-status.is-warning,
.profile-result-reason.is-warning,
.profile-result-failed-count { color: #A64B00; }
.profile-result-status.is-error,
.profile-result-reason.is-error { color: #B42327; }
.profile-result-list.active { max-height: none; }
.profile-result-failures { margin-top: 8px; font-size: var(--app-font-size-body); line-height: 20px; overflow-wrap: anywhere; }
.profile-result-failures summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; }
.profile-result-failures summary::-webkit-details-marker { display: none; }
.profile-result-failures summary .expand-arrow { display: flex; flex-shrink: 0; }
.profile-result-failures ul { margin: 8px 0; padding: 0; list-style-type: none; }
.profile-result-failures li + li { margin-top: 8px; }
.profile-result-failure-reason { display: block; }
.profile-result-failure-reason, .profile-result-failures p { color: #646A73; font-size: var(--app-font-size-caption); line-height: 18px; }
.profile-result-failures p { margin: 8px 0; }
.profile-result-failures .profile-result-reasons { color: #1d2129; }
.profile-result-actions {
  display: flex; align-items: center; gap: var(--app-space-control); margin-top: var(--app-space-control);
}
.profile-result-actions :deep(.el-button + .el-button) { margin-left: 0; }
.profile-result-copy-fallback { display: block; margin-top: 8px; color: #646A73; font-size: var(--app-font-size-caption); line-height: 18px; }
.profile-result-copy-fallback textarea {
  display: block; box-sizing: border-box; width: 100%; min-height: 72px; margin-top: 4px; padding: 8px 12px;
  border: 1px solid #E5E6EB; border-radius: 6px; outline: none; background: #fff; color: #1d2129;
  font: inherit; font-size: var(--app-font-size-caption); line-height: 18px; resize: vertical;
}
.profile-result-copy-fallback textarea:focus { border-color: #86909C; }
.profile-result-count { margin: 0; color: #1d2129; font-size: var(--app-font-size-body); font-weight: var(--app-font-weight-regular); line-height: 20px; }
.profile-result-stat { display: inline-block; white-space: pre; }
.profile-result-failed-count { font-weight: var(--app-font-weight-semibold); }
.profile-result-info { margin: 4px 0 0; font-size: 14px; line-height: 20px; }
.profile-result-time, .profile-result-reason { margin: 8px 0 0; color: #646A73; font-size: 12px; line-height: 18px; }
.profile-result-timing { display: flex; flex-direction: column; gap: 4px; }
.profile-result-reason { overflow-wrap: anywhere; }
.profile-result-scope-warning { margin: 8px 0 0; color: #A64B00; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.profile-result-hint { margin: 4px 0 0; color: #646A73; font-size: 12px; line-height: 18px; }
.profile-task-feedback :deep(.task-feedback-loading .task-feedback-text) { white-space: pre-line; }
.section-heading { font-size: var(--app-font-size-section); font-weight: var(--app-font-weight-medium); line-height: 22px; }
.group-label, .c-label { margin-bottom: 8px; font-size: var(--app-font-size-body); font-weight: var(--app-font-weight-medium); line-height: 20px; }
.source-mode-radio, .radio-block { display: flex; flex-wrap: wrap; gap: 16px; }
.source-mode-radio :deep(.el-radio), .radio-block :deep(.el-radio) { min-height: 28px; margin-right: 0; }
.custom-radio-group { gap: 8px; }
.sub-page :deep(.el-radio__label), .sub-page :deep(.el-checkbox__label) { font-family: inherit; font-size: var(--app-font-size-body); font-weight: var(--app-font-weight-regular); line-height: 20px; }

</style>

<style scoped src="../assets/output-layout.css"></style>
