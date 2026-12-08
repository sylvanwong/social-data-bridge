<script setup>
import TaskExecutionResult from './TaskExecutionResult.vue';
import { buildTaskExecutionResult } from '../utils/taskExecutionResult.mjs';
import { nextTableName } from '../utils/tableNames.mjs';
import { createDramaCommentFields, getDramaCommentEntry } from '../utils/dramaFields.mjs';
import { parseManualUrls, extractCellLink } from '../utils/sourceLinks.mjs';
import { readRecordIds, readUniqueSourceLinks } from '../utils/sourceTableRows.mjs';
import { getPendingWriteLimit, matchWrittenAppendRows, readTableRecords } from '../utils/taskWriteState.mjs';
import { resolveWritableField } from "../utils/tableFields.js";
import { createTableConfigSaver, parseTableConfigList } from '@/utils/tableOutputConfig.mjs';
import TaskFeedback from './TaskFeedback.vue';
import PageStepper from './PageStepper.vue';
import { useTaskFeedback } from '@/composables/useTaskFeedback.mjs';
import { getTaskStoppingText } from '@/utils/taskStopText';
import { bitable, DateFormatter, FieldType, NumberFormatter } from "@lark-base-open/js-sdk";
import { ElMessage } from "element-plus";
import { computed, ref, onMounted, onUnmounted, watch, nextTick } from "vue";
import request, { API_BASE_URL, FEISHU_API_BASE_URL, FEISHU_API_PATH_PREFIX, LEGACY_FEISHU_API_PATH_PREFIX, buildFeishuApiPath, feishuRequest } from '@/utils/request'
import { useIncrementalTask } from '@/composables/useIncrementalTask'

const latestExecutionResult = ref(null);

const props = defineProps({
  api_key: String,
  dramaScope: { type: String, default: '' },
})

const dramaEntry = getDramaCommentEntry(props.dramaScope);
const TASK_PLUGIN_TYPE = dramaEntry.pluginType;
const TABLE_CONFIG_API_PATH = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-config');
const TABLE_CONFIGS_API_PATH = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-configs');

let note_timer = null;
const formData = ref({
  mode: props.dramaScope ? 'manual' : 'table',
  radio: 1,
  manualUrls: "",
  noteLinkFieldId: '',
  scope: 'n',
  rowCount: 5,
  pages: 1,
  sortType: 'default',
  writeMode: 'upsert',
  table_id: "",
});
const commentPagesType = ref('pages');
const replyPagesType = ref('none');
const replyPageCount = ref(1);
const table_options = ref([]);
const fieldOptions = ref([]);
const tableFieldOptions = ref([]);
const mainOutputTableId = ref('');
const tableConfigLoadError = ref('');
let targetFieldReadId = 0;
const tableOutputConfigs = ref({});
const tableConfigsLoaded = ref(false);
let tableConfigsError = null;
let tableConfigsLoadToken = 0;
const mappingDraft = ref([]);
const mappingExpanded = ref(false);
const tableConfigLoading = ref(false);
const tableConfigApplying = ref(false);
const outputConfigReady = computed(() => tableConfigsLoaded.value && !!mainOutputTableId.value && mainOutputTableId.value === formData.value.table_id && !tableConfigApplying.value && !tableConfigLoading.value && !tableConfigLoadError.value);
const tableConfigSaving = ref(false);
const tableConfigSaves = new Map();
const loading = ref(false);
const isSubmitting = ref(true);
const hasRecoverableTask = ref(false);
const clearing = ref(false);
const recoveryRequiresReopen = ref(false);
let componentUnmounted = false;
const isCancelling = ref(false);
const activeCommentTaskId = ref('');
const profileProgress = ref({ text: "", done: false });
let page = 1;
const page_size = 20;
let total = 0;
const FIELD_SELECTION_STORAGE_KEY = dramaEntry.fieldSelectionKey;
const STREAM_TASK_STORAGE_KEY = dramaEntry.taskStorageKey;
const RESULT_BATCH_SIZE = 20;
const selectedFieldKeys = ref([]);
const fieldSelectionReady = ref(false);
const feedback = useTaskFeedback({ executionResult: latestExecutionResult });
const { toastVisible, toastText, toastType, toastLoading, taskNotice } = feedback;
const commentUpsertIndexCache = new Map();

const normalizeCommentId = (value) => {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(normalizeCommentId).filter(Boolean).join(',');
  if (typeof value === 'object') return normalizeCommentId(value.text ?? value.name ?? value.value ?? '');
  return String(value).trim();
};
const chunkRecords = (records, size = 200) => {
  const chunks = [];
  for (let index = 0; index < records.length; index += size) {
    chunks.push(records.slice(index, index + size));
  }
  return chunks;
};

const FIELD_CONFIG = [
  { key: "cid", name: "评论ID", type: FieldType.Text, defaultSelected: true, required: true, getValue: (item) => item?.cid ?? "" },
  { key: "reply_id", name: "上级评论ID", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.reply_id ?? "" },
  { key: "note_id", name: "作品ID", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.note_id ?? "" },
  { key: "note_url", name: "作品链接", legacyNames: ["视频链接"], type: FieldType.Url, defaultSelected: true, getValue: (item) => item?.note_url ?? "" },
  { key: "social_type", name: "平台", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.social_type ?? "" },
  { key: "text", name: "评论内容", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.text ?? "" },
  { key: "nickname", name: "评论者名称", legacyNames: ["作者名称"], type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.nickname ?? "" },
  { key: "social_user_number", name: "评论者账号", legacyNames: ["小红书ID"], type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.social_user_number ?? "" },
  { key: "uid", name: "评论者ID", legacyNames: ["作者ID"], type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.uid ?? "" },
  { key: "profile_url", name: "评论者主页链接", legacyNames: ["作者主页链接"], type: FieldType.Url, defaultSelected: true, getValue: (item) => item?.profile_url ?? "" },
  { key: "avatar", name: "评论者头像", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.avatar ?? "" },
  { key: "ip_label", name: "IP属地", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.ip_label ?? "" },
  { key: "digg_count", name: "点赞数", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.digg_count == null ? null : Number(item?.digg_count) || 0 },
  { key: "reply_comment_total", name: "回复数", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.reply_comment_total == null ? null : Number(item?.reply_comment_total) || 0 },
  { key: "t_create", name: "评论时间", type: FieldType.DateTime, defaultSelected: true, dateFormat: DateFormatter.DATE_TIME, getValue: (item) => (item?.t_create == null || item.t_create === '' ? null : item.t_create * 1000) },
];
if (props.dramaScope) FIELD_CONFIG.splice(0, FIELD_CONFIG.length,
  ...createDramaCommentFields(props.dramaScope, { FieldType, NumberFormatter, DateFormatter }));
// 旧任务按原字段快照写完；不向新任务的字段选择和映射入口暴露已移除字段。
const RECOVERY_DRAMA_FIELD_CONFIG = props.dramaScope
  ? createDramaCommentFields(props.dramaScope, { FieldType, NumberFormatter, DateFormatter }, { includeLegacyFields: true })
  : null;
const FIELD_TYPE_NAME = {
  [FieldType.Text]: '文本',
  [FieldType.Number]: '数字',
  [FieldType.SingleSelect]: '单选',
  [FieldType.DateTime]: '日期时间',
  [FieldType.Url]: '链接',
  [FieldType.Attachment]: '附件',
};

const getAllowedFieldTypes = (config) => {
  if (config.key === 'note_url' || config.key === 'profile_url') {
    return [FieldType.Url, FieldType.Text];
  }
  if (config.type === FieldType.Number) {
    return [FieldType.Number, FieldType.Text];
  }
  if (config.name === '评论者名称' || config.name === '平台') {
    return [FieldType.Text, FieldType.SingleSelect];
  }
  return [config.type];
};

const isFieldTypeCompatible = (fieldType, config) => {
  return getAllowedFieldTypes(config).includes(fieldType);
};

const normalizeFieldValue = (value, config, fieldType) => {
  if ((fieldType === FieldType.Number || fieldType === FieldType.DateTime) && (value == null || value === '')) return null;
  if (config.type === FieldType.Number && fieldType === FieldType.Text) {
    return String(value ?? '');
  }

  if ((config.name === '评论者名称' || config.name === '平台') && fieldType === FieldType.SingleSelect) {
    return value || null;
  }

  return value;
};

const buildFieldPayload = (config) => {
  const fieldConfig = { name: config.name, type: config.type };
  if (config.formatter) {
    fieldConfig.formatter = config.formatter;
  }
  if (config.dateFormat) {
    fieldConfig.dateFormat = config.dateFormat;
  }
  return fieldConfig;
};

const getFieldInstanceMapByConfigs = async (table, configs) => {
  const fieldMetaList = await table.getFieldMetaList();
  const fieldMetaByName = new Map(fieldMetaList.map(meta => [meta.name, meta]));
  const fieldMap = new Map();

  for (const config of configs) {
    const fieldMeta = [config.name, ...(config.legacyNames || [])]
      .map(name => fieldMetaByName.get(name))
      .find(Boolean);
    if (!fieldMeta?.id) {
      continue;
    }
    const field = await table.getFieldById(fieldMeta.id);
    fieldMap.set(config.name, field);
  }

  return fieldMap;
};

const reply_pages_options = [
  { value: -1, label: "不获取" },
  { value: 0, label: "获取全部" },
  { value: 1, label: "仅获取首页" },
  { value: 5, label: "获取前5页" },
  { value: 10, label: "获取前10页" },
  { value: 20, label: "获取前20页" },
  { value: 30, label: "获取前30页" },
  { value: 50, label: "获取前50页" },
];
const pages_options = [
  { value: 0, label: "获取全部" },
  { value: 1, label: "仅获取首页" },
  { value: 5, label: "获取前5页" },
  { value: 10, label: "获取前10页" },
  { value: 20, label: "获取前20页" },
  { value: 30, label: "获取前30页" },
  { value: 50, label: "获取前50页" },
];
const commentSortOptions = [
  { value: 'default', label: '平台默认排序', platforms: [] },
  { value: 'time_descending', label: '最新评论优先', platforms: ['小红书', '微博', 'B站', '知乎', 'YouTube', '百度贴吧', '得物'] },
  { value: 'like_count_descending', label: '点赞最多优先', platforms: ['小红书', '得物'] },
  { value: 'oldest', label: '最早评论优先（仅贴吧）', platforms: ['百度贴吧'] },
];
const commentSortPlatforms = computed(() => commentSortOptions.find(option => option.value === formData.value.sortType)?.platforms || []);
const writeModeOptions = [
  { value: 'upsert', label: '更新或新增' },
  { value: 'append', label: '始终新增' },
];

const scopeOptions = [
  { value: 'all', label: '所有行' },
  { value: 'selected', label: '选中行' },
  { value: 'n', label: '前N行' },
];

const showErrorMsg = (message) => {
  ElMessage({ message, type: "error", plain: true, duration: 3000 });
};

const showToast = (text, isLoading = true, options = {}) => {
  if (isLoading) feedback.progress(text, { stopping: isCancelling.value });
  else feedback.finish(text, options);
};

const hideToast = () => feedback.hide();
const showCompletionToast = (text, options = {}) => feedback.finish(text, options);

const stoppedCommentProgress = task => getTaskStoppingText(task, '评论');

const showFieldProgress = (message) => {
  const task = commentStreamTask.getActiveTask();
  showToast(Number(task?.latestStatus?.status) === 3 ? stoppedCommentProgress(task)
    : isCancelling.value
      ? stoppedCommentProgress(task)
      : `${message}，请勿关闭插件，关闭将中断任务`, true);
};

const getDefaultSelectedFieldKeys = () => FIELD_CONFIG
  .filter(field => field.defaultSelected || field.required)
  .map(field => field.key);

const getActiveFieldConfigs = (keys = selectedFieldKeys.value) => {
  const selectedKeySet = new Set(keys);
  const configs = props.dramaScope ? RECOVERY_DRAMA_FIELD_CONFIG : FIELD_CONFIG;
  return configs.filter(field => field.required || selectedKeySet.has(field.key));
};

const getMappingSourceFields = (index) => {
  const usedSourceKeys = new Set(
    mappingDraft.value
      .filter((item, itemIndex) => itemIndex !== index && item?.source_key)
      .map(item => item.source_key)
  );

  return FIELD_CONFIG
    .filter(field => selectedFieldKeys.value.includes(field.key))
    .map(field => ({ ...field, disabled: usedSourceKeys.has(field.key) }));
};

const getMappingTargetFields = (index) => {
  const usedTargetFieldIds = new Set(
    mappingDraft.value
      .filter((item, itemIndex) => itemIndex !== index && item?.target_field_id)
      .map(item => item.target_field_id)
  );

  return tableFieldOptions.value.map(field => ({
    ...field,
    disabled: usedTargetFieldIds.has(field.id),
  }));
};
const mappingStatus = computed(() => {
  if (!formData.value.table_id) return '选择目标表格后可设置';
  const count = mappingDraft.value.filter(item => item.source_key && item.target_field_id).length;
  return count ? `已设置 ${count} 项映射` : '尚未设置自定义映射';
});

const selectableFieldKeys = computed(() => FIELD_CONFIG.filter(field => !field.required).map(field => field.key));
const isAllFieldsSelected = computed(() => selectableFieldKeys.value.every(key => selectedFieldKeys.value.includes(key)));
const isFieldsPartiallySelected = computed(() => {
  const selectedCount = selectableFieldKeys.value.filter(key => selectedFieldKeys.value.includes(key)).length;
  return selectedCount > 0 && selectedCount < selectableFieldKeys.value.length;
});
const toggleAllFields = (checked) => {
  const requiredKeys = FIELD_CONFIG.filter(field => field.required).map(field => field.key);
  selectedFieldKeys.value = checked
    ? [...requiredKeys, ...selectableFieldKeys.value]
    : requiredKeys;
};

const loadSelectedFieldKeys = async () => {
  const defaultKeys = getDefaultSelectedFieldKeys();

  try {
    const savedValue = await bitable.bridge.getData(FIELD_SELECTION_STORAGE_KEY);

    if (!Array.isArray(savedValue)) {
      selectedFieldKeys.value = defaultKeys;
      return;
    }

    const validKeys = savedValue.filter(key => FIELD_CONFIG.some(field => field.key === key));
    const requiredKeys = FIELD_CONFIG.filter(field => field.required).map(field => field.key);
    const mergedKeys = Array.from(new Set([...validKeys, ...requiredKeys]));
    selectedFieldKeys.value = mergedKeys.length > 0 ? mergedKeys : defaultKeys;
  } catch (error) {
    console.error('读取字段勾选状态失败:', error);
    selectedFieldKeys.value = defaultKeys;
  }
};

const saveSelectedFieldKeys = async (keys) => {
  try {
    const requiredKeys = FIELD_CONFIG.filter(field => field.required).map(field => field.key);
    const nextKeys = Array.from(new Set([...keys, ...requiredKeys]));
    await bitable.bridge.setData(FIELD_SELECTION_STORAGE_KEY, [...nextKeys]);
  } catch (error) {
    console.error('保存字段勾选状态失败:', error);
  }
};

const resetParams = () => {
  loading.value = false;
  profileProgress.value = { text: "", done: false };
  page = 1;
  total = 0;
};

const closeNoteInterval = () => {
  note_timer && clearInterval(note_timer);
  note_timer = null;
};

onMounted(async () => {
  try {
    await loadFieldOptions({ silent: true });
    await loadSelectedFieldKeys();
    await loadTableOutputConfigs();
    fieldSelectionReady.value = true;
  } finally {
    if (!componentUnmounted) {
      isSubmitting.value = false;
      await resumeCommentTask();
    }
  }
});

onUnmounted(() => {
  componentUnmounted = true;
  closeNoteInterval();
  commentStreamTask.stop();
});

const loadTableOptions = async () => {
  try {
    const tableList = await bitable.base.getTableList();
    const options = await Promise.all(
      tableList.map(async (table) => ({
        id: table.id,
        name: await table.getName(),
      }))
    );
    table_options.value = options.filter(item => !!item.id);
  } catch (error) {
    console.error("获取表格列表失败:", error);
    showErrorMsg("获取表格列表失败，请稍后重试");
  }
};

const loadTargetFieldOptions = async (tableId) => {
  const readId = ++targetFieldReadId;
  mainOutputTableId.value = '';
  tableConfigLoadError.value = '';
  tableFieldOptions.value = [];
  if (!tableId) {
    tableConfigLoading.value = false;
    return;
  }
  tableConfigLoading.value = true;
  try {
    const table = await bitable.base.getTableById(tableId);
    if (componentUnmounted || readId !== targetFieldReadId) return;
    const fields = await table.getFieldMetaList();
    if (componentUnmounted || readId !== targetFieldReadId) return;
    tableFieldOptions.value = fields.map(field => ({ id: field.id, name: field.name, type: field.type }));
    mainOutputTableId.value = tableId;
  } catch (error) {
    if (componentUnmounted || readId !== targetFieldReadId) return;
    tableFieldOptions.value = [];
    tableConfigLoadError.value = error?.message || '读取目标表字段失败，请重试';
    console.error('读取目标表字段失败:', error);
  } finally {
    if (!componentUnmounted && readId === targetFieldReadId) tableConfigLoading.value = false;
  }
};

const getBaseId = async () => (await bitable.base.getSelection()).baseId || '';

const loadTableOutputConfigs = async () => {
  const token = ++tableConfigsLoadToken;
  tableConfigsLoaded.value = false;
  tableConfigsError = null;
  if (!props.api_key) return false;
  try {
    const baseId = await getBaseId();
    if (componentUnmounted || token !== tableConfigsLoadToken) return false;
    const response = await feishuRequest({
      url: TABLE_CONFIGS_API_PATH,
      method: 'get',
      headers: { authorization: `Bearer ${props.api_key}` },
      params: { plugin_type: TASK_PLUGIN_TYPE, base_id: baseId },
    });
    if (componentUnmounted || token !== tableConfigsLoadToken) return false;
    if (response.data?.sta !== undefined && Number(response.data.sta) !== 0) throw new Error(response.data.msg || '读取输出表配置失败');
    const data = response.data?.data || response.data;
    const list = parseTableConfigList(data);
    tableOutputConfigs.value = Object.fromEntries(list.filter(item => item?.target_table_id).map(item => [item.target_table_id, item]));
    tableConfigsLoaded.value = true;
    if (formData.value.radio === 2 && formData.value.table_id) {
      await applyTableOutputConfig(formData.value.table_id);
    }
    return true;
  } catch (error) {
    if (componentUnmounted || token !== tableConfigsLoadToken) return false;
    tableConfigsError = error;
    console.error('读取评论表格配置失败:', error);
    return false;
  }
};

const applyTableOutputConfig = async (tableId) => {
  if (!tableConfigsLoaded.value) return;
  tableConfigApplying.value = true;
  const config = tableConfigSaves.get(tableId)?.config || tableOutputConfigs.value[tableId];
  formData.value.writeMode = config?.write_mode || 'upsert';
  mappingDraft.value = Array.isArray(config?.field_mappings)
    ? config.field_mappings
      .filter(item => !props.dramaScope || FIELD_CONFIG.some(field => field.key === item.source_key))
      .map(item => ({ ...item }))
    : [];
  const loading = loadTargetFieldOptions(tableId);
  const readId = targetFieldReadId;
  try { await loading; } finally {
    if (!componentUnmounted && readId === targetFieldReadId) tableConfigApplying.value = false;
  }
};

const persistTableOutputConfig = createTableConfigSaver(async ({ targetTableId, writeMode, fieldMappings }) => {
  if (componentUnmounted) return;
  tableConfigSaving.value = true;
  try {
    const table = await bitable.base.getTableById(targetTableId);
    const payload = {
      plugin_type: TASK_PLUGIN_TYPE,
      base_id: await getBaseId(),
      target_table_id: targetTableId,
      target_table_name: await table.getName(),
      write_mode: writeMode,
      field_mappings: fieldMappings,
    };
    if (componentUnmounted) return;
    const response = await feishuRequest({ url: TABLE_CONFIG_API_PATH, method: 'put', headers: { authorization: `Bearer ${props.api_key}` }, data: payload });
    if (componentUnmounted) return;
    if (response.data?.sta !== 0) throw new Error(response.data?.msg || '保存评论表格配置失败');
    const saved = response.data?.data || response.data;
    tableOutputConfigs.value = { ...tableOutputConfigs.value, [targetTableId]: saved };
  } finally {
    tableConfigSaving.value = false;
  }
});
const saveTableOutputConfig = async () => {
  if (!outputConfigReady.value) return;
  const targetTableId = formData.value.table_id;
  if (componentUnmounted || formData.value.radio !== 2 || !targetTableId || tableConfigApplying.value) return;
  const writeMode = formData.value.writeMode;
  const fields = tableFieldOptions.value;
  const fieldMappings = mappingDraft.value
    .filter(item => item.source_key && item.target_field_id)
    .map(item => {
      const source = FIELD_CONFIG.find(field => field.key === item.source_key);
      const target = fields.find(field => field.id === item.target_field_id);
      return {
        ...item,
        source_name: source?.name || item.source_name || '',
        target_field_name: target?.name || item.target_field_name || '',
        target_field_type: target?.type ?? item.target_field_type,
      };
    });
  const saving = persistTableOutputConfig({ targetTableId, writeMode, fieldMappings });
  tableConfigSaves.set(targetTableId, { saving, config: { write_mode: writeMode, field_mappings: fieldMappings } });
  try {
    await saving;
  } catch (error) {
    if (!componentUnmounted) console.error('保存评论表格配置失败:', error);
  } finally {
    if (tableConfigSaves.get(targetTableId)?.saving === saving) tableConfigSaves.delete(targetTableId);
  }
};

const loadFieldOptions = async ({ silent = false } = {}) => {
  try {
    const table = await bitable.base.getActiveTable();
    const view = await table.getActiveView();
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

const getRecordIdListByScope = (table, scope, rowCount) =>
  readRecordIds(table, scope, rowCount, ElMessage);

const getNoteUrlsByFieldId = async (table, recordIds, fieldId) => {
  if (!props.dramaScope) return readUniqueSourceLinks(table, recordIds, fieldId);
  const field = await table.getFieldById(fieldId);
  const inputs = [];
  for (const recordId of recordIds) {
    const value = extractCellLink(await field.getValue(recordId));
    if (value) inputs.push(...parseManualUrls(value));
  }
  return [...new Set(inputs)];
};

watch(
  () => formData.value.radio,
  (radio) => {
    if (radio === 2) {
      loadTableOptions();
    } else {
      formData.value.table_id = "";
    }
  }
);

watch(
  () => formData.value.table_id,
  async (tableId) => {
    mappingExpanded.value = false;
    if (!tableId) {
      mappingDraft.value = [];
      tableConfigApplying.value = false;
      await loadTargetFieldOptions('');
      return;
    }
    if (tableConfigsLoaded.value) {
      await applyTableOutputConfig(tableId);
    } else {
      mappingDraft.value = [];
      tableConfigApplying.value = false;
      await loadTargetFieldOptions(tableId);
    }
  }
);

watch([() => formData.value.writeMode, mappingDraft], saveTableOutputConfig, { deep: true });

watch(
  () => formData.value.mode,
  (mode) => {
    if (mode === 'table') {
      loadFieldOptions({ silent: false });
    }
  }
);

const createSequentialTable = async (baseTableName, assertActive = () => {}) => {
  try {
    const existingTables = await bitable.base.getTableMetaList();
    assertActive();
    const name = nextTableName(baseTableName, existingTables.map(table => table.name));
    return await bitable.base.addTable({ name });
  } catch (error) {
    console.error("获取表格序号失败：", error);
    throw error;
  }
};

const createAndWriteData = async (list, type, task_id, targetTableId = "", options = {}) => {
  if (!list || list.length == 0) {
    ElMessage({ message: list ? "获取数据为空" : "获取数据异常，请稍后重试", type: "warning", plain: true });
    resetParams();
    return;
  }
  try {
    const activeFieldConfigs = getActiveFieldConfigs(options.selectedFieldKeys);
    const fields = activeFieldConfigs.map(buildFieldPayload);
    const ensureFieldDisplayConfig = async (field, config) => {
      const fieldType = await field.getType();
      if (config.formatter && fieldType === FieldType.Number) {
        options.assertActive?.();
        await field.setFormatter(config.formatter);
      }
      if (config.dateFormat && fieldType === FieldType.DateTime) {
        options.assertActive?.();
        await field.setDateFormat(config.dateFormat);
      }
    };

    let resolvedTargetTableId = targetTableId;
    if (!type && !resolvedTargetTableId) {
      const tableName = options.tableName || '社媒评论加载工具';
      options.onProgress?.('正在创建评论目标表...');
      const { tableId } = await createSequentialTable(tableName, options.assertActive);
      options.assertActive?.();
      resolvedTargetTableId = tableId;
      await options.onTargetTableReady?.(tableId);
      const newTable = await bitable.base.getTable(tableId);
      options.assertActive?.();
      await bitable.ui.switchToTable(tableId);
      const fieldMetaList = await newTable.getFieldMetaList();
      const firstFieldId = fieldMetaList[0]?.id;
      if (firstFieldId) {
        options.onProgress?.(`正在创建字段 1/${fields.length}：${activeFieldConfigs[0].name}...`);
        options.assertActive?.();
        await newTable.setField(firstFieldId, { ...fields[0] });
      }
      for (let i = 1; i < fields.length; i++) {
        options.onProgress?.(`正在创建字段 ${i + 1}/${fields.length}：${activeFieldConfigs[i].name}...`);
        options.assertActive?.();
        await newTable.addField({ ...fields[i] });
      }
      options.onProgress?.('正在设置字段格式...');
    }

    const activeTable = resolvedTargetTableId
      ? await bitable.base.getTableById(resolvedTargetTableId)
      : await bitable.base.getActiveTable();

    if (resolvedTargetTableId) {
      let existingFieldMap = await getFieldInstanceMapByConfigs(activeTable, activeFieldConfigs);
      const mappingBySource = new Map(
        (options.fieldMappings || mappingDraft.value)
          .filter(item => item.source_key && item.target_field_id)
          .map(item => [item.source_key, item.target_field_id])
      );

      if (options.reconcile && !mappingBySource.has('cid') && !existingFieldMap.has('评论ID')) {
        throw new Error('评论ID字段不可用，无法核对已写入结果，请恢复字段后重试');
      }
      const missingFields = activeFieldConfigs.filter(config =>
        !mappingBySource.has(config.key) && !existingFieldMap.has(config.name)
      );
      if (missingFields.length) {
        options.onProgress?.(`正在创建字段（共 ${missingFields.length} 个）...`);
      }
      for (const [index, config] of missingFields.entries()) {
        options.onProgress?.(`正在创建字段 ${index + 1}/${missingFields.length}：${config.name}...`);
        options.assertActive?.();
        await activeTable.addField(buildFieldPayload(config));
      }

      existingFieldMap = await getFieldInstanceMapByConfigs(activeTable, activeFieldConfigs);
      options.onProgress?.('正在设置字段格式...');
      for (const config of activeFieldConfigs) {
        const mappedFieldId = mappingBySource.get(config.key);
        const field = mappedFieldId
          ? await activeTable.getFieldById(mappedFieldId)
          : existingFieldMap.get(config.name);
        if (!field) {
          throw new Error(`字段 ${config.name} 创建后读取失败`);
        }
        try {
          await ensureFieldDisplayConfig(field, config);
        } catch (error) {
          console.error(`设置字段 ${config.name} 格式失败:`, error);
        }
      }
      const records = [];
      const normalizedRecords = [];
      for (const item of list) {
        options.assertActive?.();
        const record = [];
        const fieldsById = {};
        for (const config of activeFieldConfigs) {
          const mappedFieldId = mappingBySource.get(config.key);
          const sourceField = mappedFieldId
            ? await activeTable.getFieldById(mappedFieldId)
            : existingFieldMap.get(config.name);
          if (!sourceField) {
            throw new Error(`字段 ${config.name} 映射目标不存在`);
          }
          const { field, fieldType } = await resolveWritableField(activeTable, sourceField);
          if (!isFieldTypeCompatible(fieldType, config)) {
            throw new Error(`字段类型不匹配:字段"${config.name}"，仅支持${getAllowedFieldTypes(config).map(type => FIELD_TYPE_NAME[type] || type).join(' / ')}`);
          }
          const value = normalizeFieldValue(config.getValue(item), config, fieldType);
          const cell = await field.createCell(value);
          record.push(cell);
          fieldsById[field.id] = await cell.getValue();
        }
        records.push(record);
        normalizedRecords.push(fieldsById);
      }
      if (options.appendState) {
        const state = options.appendState;
        const keyFieldId = mappingBySource.get('cid') || existingFieldMap.get('评论ID')?.id;
        const fieldIds = Object.keys(normalizedRecords[0]);
        const keyOf = fields => {
          const value = fields[keyFieldId];
          return Array.isArray(value) ? value.map(part => part.text).join('') : String(value ?? '');
        };
        const keys = normalizedRecords.map(keyOf);
        if (!keyFieldId || keys.some(key => !key.trim())) throw new Error('评论ID缺失，无法核对追加写入');
        if (options.reconcile && (state.pendingCount !== keys.length
          || JSON.stringify(state.fieldIds) !== JSON.stringify(fieldIds)
          || JSON.stringify(state.matchKeys) !== JSON.stringify(keys))) {
          throw new Error('待核对评论批次或目标字段已变化，已保留原进度');
        }
        const expected = new Set(keys);
        const conditions = [...expected].map(value => ({ fieldId: keyFieldId, operator: 'is', value }));
        const candidates = await readTableRecords(activeTable, options.assertActive, { conjunction: 'or', conditions });
        let pending = records;
        if (options.reconcile) {
          const matches = matchWrittenAppendRows(keys, candidates, state.knownRecordIds, keyOf, state.confirmedRecordIds);
          if (matches.some(Boolean)) state.confirmedRecordIds = matches.map(id => id ?? null);
          pending = records.filter((_, index) => !matches[index]);
        } else {
          Object.assign(state, { fieldIds, matchKeys: keys, pendingCount: keys.length,
            knownRecordIds: candidates.filter(row => expected.has(keyOf(row.fields))).map(row => row.recordId) });
        }
        if (pending.length) {
          await options.onBeforeWrite?.();
          await options.assertCanWrite?.();
          options.assertActive?.();
          const created = await activeTable.addRecords(pending);
          if (created.length !== pending.length) throw new Error('评论写入未完成，请恢复任务重试');
        }
      } else if (options.writeMode === 'upsert' || options.reconcile) {
        await options.onBeforeWrite?.();
        const keyFieldId = mappingBySource.get('cid') || existingFieldMap.get('评论ID')?.id;
        if (!keyFieldId) throw new Error('更新或新增需要“评论ID”字段');

        const uniqueRecords = new Map();
        let skippedCount = 0;
        list.forEach((item, index) => {
          const cid = normalizeCommentId(item?.cid);
          if (!cid) {
            skippedCount += 1;
            return;
          }
          uniqueRecords.set(cid, { record: records[index], fields: normalizedRecords[index] });
        });
        if (skippedCount > 0) {
          ElMessage({ message: `${skippedCount} 条评论缺少评论ID，未写入`, type: 'warning', plain: true });
        }

        const indexCache = options.upsertIndex || commentUpsertIndexCache;
        const cacheKey = `${options.upsertCacheKey || 'default'}:${activeTable.id}:${keyFieldId}`;
        // 异常批次可能已部分写入，必须重新查表，不能沿用失败前的索引。
        let existingByCid = options.reconcile ? null : indexCache.get(cacheKey);
        if (!existingByCid) {
          existingByCid = new Map();
          let pageToken;
          do {
            options.assertActive?.();
            const result = await activeTable.getRecordsByPage({ pageSize: 200, pageToken });
            for (const record of result.records || []) {
              const cid = normalizeCommentId(record.fields?.[keyFieldId]);
              if (cid) existingByCid.set(cid, record.recordId);
            }
            pageToken = result.hasMore ? result.pageToken : undefined;
          } while (pageToken !== undefined);
          indexCache.set(cacheKey, existingByCid);
        }

        const pendingUpdates = [];
        const pendingCreates = [];
        uniqueRecords.forEach(({ record, fields }, cid) => {
          const recordId = existingByCid.get(cid);
          if (recordId) {
            if (!options.reconcile || options.writeMode === 'upsert') pendingUpdates.push({ recordId, fields });
          } else {
            pendingCreates.push({ cid, record });
          }
        });

        for (const updates of chunkRecords(pendingUpdates)) {
          if (options.assertCanWrite) await options.assertCanWrite();
          options.assertActive?.();
          await activeTable.setRecords(updates);
        }
        for (const creates of chunkRecords(pendingCreates)) {
          if (options.assertCanWrite) await options.assertCanWrite();
          options.assertActive?.();
          const created = await activeTable.addRecords(creates.map(item => item.record));
          created.forEach((recordId, index) => existingByCid.set(creates[index].cid, recordId));
        }
      } else {
        await options.onBeforeWrite?.();
        options.assertActive?.();
        await activeTable.addRecords(records);
      }
      if (options.stopAfterCurrentBatch) return { tableId: activeTable.id };
      resetParams();
      return;
    }

    const fieldList = [];
    for (const config of fields) {
      const field = await activeTable.getField(config.name);
      await ensureFieldDisplayConfig(field, config);
      fieldList.push(field);
    }
    let records = [];
    for (const item of list) {
      options.assertActive?.();
      let record = [];
      for (let i = 0; i < fields.length; i++) {
        const mapping = activeFieldConfigs[i];
        const { field, fieldType } = await resolveWritableField(activeTable, fieldList[i]);
        if (!isFieldTypeCompatible(fieldType, mapping)) {
          throw new Error(`字段类型不匹配:字段"${mapping.name}"，仅支持${getAllowedFieldTypes(mapping).map(type => FIELD_TYPE_NAME[type] || type).join(' / ')}`);
        }
        const value = normalizeFieldValue(mapping.getValue(item), mapping, fieldType);
        record.push(await field.createCell(value));
      }
      records.push(record);
    }
    await options.onBeforeWrite?.();
    options.assertActive?.();
    await activeTable.addRecords(records);
    if (options.stopAfterCurrentBatch) return { tableId: activeTable.id };
    resetParams();
  } catch (error) {
    console.error("🚀 ~ createAndWriteData ~ error:", error)
    if (options.stopAfterCurrentBatch) {
      throw error;
    }
    resetParams();
  }
};

const commentTaskApiPath = (task, path) => buildFeishuApiPath(path,
  task.apiPathPrefix ?? LEGACY_FEISHU_API_PATH_PREFIX);

const getCommentResultLimit = task => getPendingWriteLimit({ ...task, pendingWrite: task.pendingCommentWrite }, RESULT_BATCH_SIZE) ?? RESULT_BATCH_SIZE;

const commentStreamTask = useIncrementalTask({
  requestStop: task => cancelCommentTask(task),
  storageKey: STREAM_TASK_STORAGE_KEY,
  operationTimeoutMs: 180000,
  isTerminal: (status) => [1, 2, 3].includes(Number(status.status)),
  getStatus: async (task) => (await feishuRequest({
    url: commentTaskApiPath(task, `/v1/feishu/comment/task?task_id=${encodeURIComponent(task.taskId)}`),
    method: 'get', baseURL: task.apiBaseUrl ?? API_BASE_URL,
    params: { supports_partial_results: 1 }, headers: { authorization: `Bearer ${props.api_key}` },
  })).data,
  getResults: async (task) => (await feishuRequest({
    url: commentTaskApiPath(task, '/v1/feishu/comment/list'),
    method: 'post', baseURL: task.apiBaseUrl ?? API_BASE_URL,
    headers: { authorization: `Bearer ${props.api_key}` },
    data: { task_id: task.taskId, after_id: task.cursor || '', limit: getCommentResultLimit(task), include_count: Number(task.latestStatus?.status) === 3 },
  })).data,
  writeBatch: async (items, task, controls) => {
    if (items.some(item => !normalizeCommentId(item?.cid))) {
      throw new Error('评论ID缺失，已暂停写入，剩余结果仍保留');
    }
    // 旧更新任务没有标记时仍可按评论 ID 核对。追加任务已在取数前校验原批次。
    const reconcile = task.pendingCommentWrite ?? !!task.targetTableId;
    const appendState = task.writeMode === 'append' ? (task.appendState ||= {}) : undefined;
    task.pendingCommentWrite = reconcile;
    if (reconcile) showFieldProgress('正在按评论ID核对已写入结果...');
    const result = await createAndWriteData(items, task.targetTableId ? 'stream' : '', task.taskId, task.targetTableId || '', {
      stopAfterCurrentBatch: true,
      ...(task.dramaScope ? { tableName: task.dramaScope === 'series' ? '红果整剧剧评' : '红果单集评论' } : {}),
      writeMode: task.writeMode || 'upsert',
      reconcile, appendState,
      onBeforeWrite: async () => {
        // 字段准备完成后、写记录前保存；成功后随结果游标一起清除。
        controls.assertActive();
        task.pendingCommentWrite = true;
        if (appendState) task.pendingWriteCount = items.length;
        await controls.saveProgress();
      },
      fieldMappings: task.fieldMappings || [],
      selectedFieldKeys: task.selectedFieldKeys,
      upsertCacheKey: task.taskId,
      assertActive: controls.assertActive,
      assertCanWrite: controls.assertCanWrite,
      onProgress: (message) => { controls.assertActive(); showFieldProgress(message); },
      onTargetTableReady: async (tableId) => {
        controls.assertActive();
        task.targetTableId = tableId;
        await controls.saveProgress();
      },
    });
    task.targetTableId = result?.tableId || task.targetTableId;
    task.pendingCommentWrite = false;
    if (appendState) { delete task.appendState; delete task.pendingWriteCount; }
  },
  onProgress: (status, task, phase) => {
    clearing.value = phase === 'clearing';
    if (clearing.value) {
      feedback.progress('正在清理任务进度…');
      return;
    }
    if (Number(status.status) === 3) {
      isCancelling.value = true;
      showToast(stoppedCommentProgress(task), true);
      return;
    }
    if (status.status_text === 'cancel_requested' || status.cancel_requested) {
      isCancelling.value = true;
      showToast(stoppedCommentProgress(task), true);
      return;
    }
    const processed = Number(status.processed) || 0;
    const totalCount = Number(status.total) || 0;
    showToast(`已处理 ${totalCount ? `${processed}/${totalCount}` : processed} 个作品，已写入 ${task.writtenCount || 0} 条评论`, true);
  },
  onWriting: (items, task) => showToast(isCancelling.value
    ? stoppedCommentProgress(task)
    : `正在写入 ${items.length} 条评论，已写入 ${task.writtenCount || 0} 条`, true),
  onFinish: async (status, task) => {
    latestExecutionResult.value = buildTaskExecutionResult(status, task, { kind: 'comment' });
    clearing.value = false;
    hasRecoverableTask.value = false;
    recoveryRequiresReopen.value = false;
    loading.value = false;
    isCancelling.value = false;
    activeCommentTaskId.value = '';
    if (Number(status.status) === 3) {
      showCompletionToast(`任务已停止，已写入 ${task.writtenCount || 0} 条评论`, { stopped: true });
      return;
    }
    const fallbackCount = Number(status.sort_fallback_count) || 0;
    const sortMessage = fallbackCount > 0 ? `，其中 ${fallbackCount} 个作品使用了默认排序` : '';
    showCompletionToast((Number(status.status) === 2 ? (status.reason || '任务失败') : `处理完成，已写入 ${task.writtenCount || 0} 条评论`) + sortMessage, { type: Number(status.status) === 2 ? 'error' : undefined, empty: !task.writtenCount });
  },
  onError: async (error, task) => {
    latestExecutionResult.value = { ...buildTaskExecutionResult(task?.latestStatus, task || {}, { kind: 'comment' }), status: task?.taskId || error.taskCreated || error.requiresReopen ? 'paused' : 'interrupted', reason: error?.response?.data?.msg || error.message || '任务已暂停' };
    clearing.value = false;
    hasRecoverableTask.value = !!(task?.taskId || error.taskCreated || error.requiresReopen);
    recoveryRequiresReopen.value = !!error.requiresReopen;
    loading.value = false;
    isCancelling.value = false;
    activeCommentTaskId.value = '';
    feedback.fail(error, { persist: hasRecoverableTask.value, requiresReopen: recoveryRequiresReopen.value });
  },
});

const resumeCommentTask = async (endMissingTarget = false, expectedTask) => {
  if (componentUnmounted || isSubmitting.value || loading.value) return;
  if (recoveryRequiresReopen.value) {
    return;
  }
  if (endMissingTarget === 'paused') {
    if (!feedback.endPausedAction.value) return;
    return feedback.endMissingTargetTask(loading, hasRecoverableTask, recoveryRequiresReopen, undefined, undefined, feedback.endPausedAction);
  }
  if (endMissingTarget && feedback.missingTargetAction?.value) {
    return feedback.endMissingTargetTask(loading, hasRecoverableTask, recoveryRequiresReopen, task => resumeCommentTask(false, task));
  }
  isSubmitting.value = true;
  loading.value = true;
  latestExecutionResult.value = null;
  let fallbackEndAction = feedback.endPausedAction?.value;
  feedback.begin('正在检查未完成任务…');
  await nextTick();
  try {
    if (componentUnmounted) return;
    const resumed = await commentStreamTask.resume((task) => {
      if ((task.dramaScope || '') !== (props.dramaScope || '')) throw new Error('任务与当前评论入口不匹配，请返回原入口恢复');
      fallbackEndAction = null;
      hasRecoverableTask.value = true;
      activeCommentTaskId.value = task.taskId;
      loading.value = true;
      const status = task.latestStatus;
      isCancelling.value = Number(status?.status) === 3 || status?.status_text === 'cancel_requested' || !!status?.cancel_requested;
      showToast(isCancelling.value ? stoppedCommentProgress(task) : '正在恢复未完成的评论数据获取任务...', true);
    }, expectedTask, () => { hasRecoverableTask.value = false; });
    if (!componentUnmounted && !resumed) {
      loading.value = false;
      if (hasRecoverableTask.value) feedback.fail('未读取到当前表格的恢复进度，请核对当前多维表格和已写入结果后重试恢复', { persist: true });
      else hideToast();
    }
    return resumed;
  } catch (error) {
    if (componentUnmounted) return;
    hasRecoverableTask.value = true;
    recoveryRequiresReopen.value = !!error.requiresReopen;
    loading.value = false;
    feedback.fail(error, { persist: true, requiresReopen: recoveryRequiresReopen.value, fallbackEndAction });
  } finally {
    if (!componentUnmounted) isSubmitting.value = false;
  }
};

const cancelCommentTask = async (savedTask) => {
  const task = savedTask || commentStreamTask.getActiveTask();
  if (!task?.taskId || (!savedTask && (isCancelling.value || clearing.value))) {
    return;
  }

  if (!savedTask) {
    isCancelling.value = true;
    showToast(stoppedCommentProgress(task), true);
  }
  try {
    const response = await feishuRequest({
      url: commentTaskApiPath(task, '/v1/feishu/comment/task/cancel'),
      method: 'post',
      baseURL: task.apiBaseUrl ?? API_BASE_URL,
      headers: { authorization: `Bearer ${props.api_key}` },
      data: { task_id: task.taskId },
    });
    const res = response.data;
    if (res?.sta !== 0) {
      throw new Error(res?.msg || '停止任务失败');
    }
    return res.data;
  } catch (error) {
    if (savedTask) throw error;
    if (commentStreamTask.getActiveTask() !== task || clearing.value) return;
    const status = task.latestStatus;
    isCancelling.value = Number(status?.status) === 3 || status?.status_text === 'cancel_requested' || !!status?.cancel_requested;
    showToast(isCancelling.value ? stoppedCommentProgress(task) : `任务继续执行，已写入 ${task.writtenCount || 0} 条评论`, true);
    console.error('停止评论数据获取任务失败:', error);
    showErrorMsg(error.message || '停止任务失败，请稍后重试');
  }
};

const postNoteTask = async (targetTableId = "", urlText = "", extraPayload = {}) => {
  if (componentUnmounted) return;
  const fields = [...selectedFieldKeys.value];
  showToast('正在提交评论数据获取任务...请勿关闭插件，关闭将中断任务', true);
  const resumed = await commentStreamTask.submit(async () => {
    const response = await feishuRequest({
      url: buildFeishuApiPath('/v1/feishu/comment/task'),
      method: "post",
      headers: { 'authorization': `Bearer ${props.api_key}` },
      data: {
        url: urlText,
        ...extraPayload,
        ...(props.dramaScope ? { social_type: 'hongguo', hongguo_comment_scope: props.dramaScope, sort_type: 'default' } : {}),
        selected_field_keys: fields,
      },
    });
    const res = response.data;
    if (res.sta != 0) throw new Error(res.msg || '提交任务失败');
    const data = res.data;
    return {
      taskId: data.task_id,
      ...(props.dramaScope ? { dramaScope: props.dramaScope } : {}),
      targetTableId,
      pendingCommentWrite: false,
      selectedFieldKeys: fields,
      apiBaseUrl: FEISHU_API_BASE_URL,
      apiPathPrefix: FEISHU_API_PATH_PREFIX,
      writeMode: formData.value.writeMode,
      fieldMappings: mappingDraft.value.map(item => ({ ...item })),
    };
  }, task => {
    hasRecoverableTask.value = true;
    activeCommentTaskId.value = task.taskId;
  });
  if (!componentUnmounted && resumed === false) {
    hasRecoverableTask.value = true;
    loading.value = false;
    activeCommentTaskId.value = '';
    feedback.fail('未读取到当前表格的恢复进度，请核对当前多维表格和已写入结果后重试恢复', { persist: true });
  }
};

const getNoteData = async (targetTableId, urlList, pageParams) => {
  if (urlList.length === 0) {
    loading.value = false;
    showCompletionToast('没有可处理的作品链接', { empty: true });
    return;
  }

  loading.value = true;
  await postNoteTask(targetTableId, urlList.join('\n'), { ...pageParams, sort_type: formData.value.sortType });
};

const validateTableFields = async (tableId, options = {}) => {
  try {
    if ((options.fieldMappings || mappingDraft.value).some(item => !item.source_key || !item.target_field_id)) throw new Error('请完成字段映射，或删除未完成的映射');
    const activeTable = await bitable.base.getTableById(tableId);
    const fieldMetaList = await activeTable.getFieldMetaList();
    const fieldIdByName = new Map(fieldMetaList.map(meta => [meta.name, meta.id]));
    const mappingBySource = new Map((options.fieldMappings || mappingDraft.value)
      .filter(mapping => mapping?.source_key && mapping?.target_field_id)
      .map(mapping => [mapping.source_key, mapping.target_field_id]));
    for (const config of getActiveFieldConfigs()) {
      const fieldId = mappingBySource.get(config.key) || [config.name, ...(config.legacyNames || [])]
        .map(name => fieldIdByName.get(name))
        .find(Boolean);
      if (!fieldId) continue;
      const fieldMeta = fieldMetaList.find(meta => meta.id === fieldId);
      if (!fieldMeta) {
        throw new Error(`字段"${config.name}"映射的目标字段不存在，请重新选择目标字段后重试`);
      }
      if (config.type && !isFieldTypeCompatible(fieldMeta.type, config)) {
        throw new Error(`字段类型不匹配:字段"${config.name}" 的类型是 ${FIELD_TYPE_NAME[fieldMeta.type] || fieldMeta.type}，仅支持 ${getAllowedFieldTypes(config).map(type => FIELD_TYPE_NAME[type] || type).join(' / ')}`);
      }
    }
    return true;
  } catch (error) {
    console.error("验证表格字段时出错:", error);
    if (options.throwOnError) throw error;
    feedback.fail(error);
    return false;
  }
};

const commit = async () => {
  if (hasRecoverableTask.value) return resumeCommentTask();
  if (isSubmitting.value || loading.value) return;
  isSubmitting.value = true;
  try {
    if (!props.api_key) { showErrorMsg("请输入 API Key"); return; }
    const { radio, table_id, mode, manualUrls, noteLinkFieldId, scope, rowCount } = formData.value;
    const pages = commentPagesType.value === 'all' ? 0 : formData.value.pages;
    const replyPages = replyPagesType.value === 'none' ? -1 : replyPagesType.value === 'all' ? 0 : replyPageCount.value;
    if (commentPagesType.value === 'pages' && (!Number.isInteger(pages) || pages < 1 || pages > 50)) {
      showErrorMsg('主评论页数须为1到50的整数');
      return;
    }
    if (replyPagesType.value === 'pages' && (!Number.isInteger(replyPages) || replyPages < 1 || replyPages > 50)) {
      showErrorMsg('子评论页数须为1到50的整数');
      return;
    }
    const pageParams = { pages, reply_pages: replyPages };
    if (radio === 2 && !table_id) { showErrorMsg("请选择现有表格"); return; }
    if (mode === 'manual' && !String(manualUrls || '').trim()) { showErrorMsg("请输入作品链接"); return; }
    if (mode !== 'manual' && !noteLinkFieldId) { showErrorMsg("请选择作品链接字段"); return; }
    if (mode !== 'manual' && noteLinkFieldId === 'nodata') {
      showErrorMsg("未在数据表页面，无法读取字段信息。请先打开目标数据表，再重试操作。");
      return;
    }
    loading.value = true;
    latestExecutionResult.value = null;
    feedback.begin('正在启动评论列表获取...请勿关闭插件，关闭将中断任务');
    await nextTick();
    const sourceTable = mode === 'manual' ? null : await bitable.base.getActiveTable();
    if (componentUnmounted) return;
    if (radio === 2 && !tableConfigsLoaded.value) {
      showToast('正在读取输出表配置…', true);
      const loaded = await loadTableOutputConfigs();
      if (componentUnmounted) return;
      if (!loaded) throw tableConfigsError || new Error('读取输出表配置失败');
    }
    let urlList = [];
    if (mode === 'manual') {
      urlList = parseManualUrls(manualUrls);
    } else {
      showToast('正在读取待处理记录...请勿关闭插件，关闭将中断任务', true);
      const recordIdList = await getRecordIdListByScope(sourceTable, scope, rowCount);
      if (!recordIdList) {
        loading.value = false;
        hideToast();
        return;
      }
      showToast('正在读取作品链接...请勿关闭插件，关闭将中断任务', true);
      urlList = await getNoteUrlsByFieldId(sourceTable, recordIdList, noteLinkFieldId);
    }
    if (radio === 2) {
      showToast('正在检查目标表字段...请勿关闭插件，关闭将中断任务', true);
      const isValid = await validateTableFields(table_id, { throwOnError: true });
      if (isValid) await getNoteData(table_id, urlList, pageParams);
      else { loading.value = false; showCompletionToast('目标字段校验未通过，任务未开始', { type: 'error' }); }
      return;
    }
    await getNoteData("", urlList, pageParams);
  } catch (error) {
    console.error('提交评论列表获取任务失败:', error);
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
  if (loading.value && activeCommentTaskId.value) return 'running';
  if (loading.value || isSubmitting.value) return 'submitting';
  if (hasRecoverableTask.value) return 'recoverable';
  return 'idle';
});

const handleTaskAction = () => {
  if (taskActionState.value === 'recoverable') return resumeCommentTask(true);
  if (taskActionState.value === 'running') {
    return cancelCommentTask();
  }
  if (taskActionState.value === 'idle') {
    return commit();
  }
};

watch(selectedFieldKeys, (keys) => {
  if (!fieldSelectionReady.value) {
    return;
  }

  const requiredKeys = FIELD_CONFIG.filter(field => field.required).map(field => field.key);
  const mergedKeys = Array.from(new Set([...keys, ...requiredKeys]));

  if (mergedKeys.length !== keys.length) {
    selectedFieldKeys.value = mergedKeys;
    return;
  }

  saveSelectedFieldKeys(mergedKeys);
}, { deep: true });
</script>

<template>
  <div class="sub-page">
    <div class="sub-page-header">
      <span class="sub-page-back" @click="$emit('back')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="16" height="16">
          <polyline points="15 18 9 12 15 6"></polyline>
        </svg>
      </span>
      <span class="sub-page-title">{{ dramaEntry.title }}</span>
    </div>
    <div class="form-card">
      <div class="section-heading"><span class="section-step">1</span><span>获取设置</span></div>
      <div class="group-label">{{ dramaEntry.inputLabel }}来源</div>
      <el-radio-group v-model="formData.mode" class="radio-block source-mode-radio" :disabled="loading || isSubmitting">
        <el-radio value="table">从表格选取</el-radio>
        <el-radio value="manual">手动输入</el-radio>
      </el-radio-group>
      <el-form ref="form" class="form" :model="formData" label-position="top" :disabled="loading || isSubmitting" :inert="(loading || isSubmitting) ? '' : null" :aria-busy="loading || isSubmitting">
        <template v-if="formData.mode === 'table'">
          <el-form-item>
            <div slot="label" class="c-label">
              {{ dramaEntry.inputLabel }}
              <el-tooltip effect="dark" placement="top">
                <template #content>支持多条{{ dramaEntry.inputLabel }}，<br />可换行或逗号分隔</template>
                <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png"
                  class="help-icon" />
              </el-tooltip>
            </div>
            <el-select
              v-model="formData.noteLinkFieldId"
              filterable
              placeholder="输入字段名称搜索或选择"
              no-match-text="未找到匹配字段"
              style="width: 100%"
              @visible-change="handleLinkFieldDropdownVisibleChange"
            >
              <el-option v-for="field in fieldOptions" :key="field.id" :label="field.name" :value="field.id" />
            </el-select>
          </el-form-item>

          <el-form-item>
            <div slot="label" class="c-label">
              输入行范围
              <el-tooltip effect="dark" placement="top">
                <template #content>选择要执行的输入行范围</template>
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
        </template>

        <template v-else>
          <el-form-item>
            <div slot="label" class="c-label">
              {{ dramaEntry.inputLabel }}
              <el-tooltip effect="dark" placement="top">
                <template #content>支持多条{{ dramaEntry.inputLabel }}，<br />可换行或逗号分隔</template>
                <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png"
                  class="help-icon" />
              </el-tooltip>
            </div>
            <el-input
              v-model="formData.manualUrls"
              type="textarea"
              :rows="4"
              class="c-input"
              :placeholder="`请输入${dramaEntry.inputLabel}，多个输入请换行或用逗号分隔`"
            />
          </el-form-item>
        </template>

        <el-form-item label="">
          <div slot="label" class="c-label">
            主评论数据提取范围
            <el-tooltip effect="dark" placement="top">
              <template #content>每页 10 积分，实际扣费会按照<br />提取的页数进行计算</template>
              <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png"
                class="help-icon" />
            </el-tooltip>
          </div>
          <el-radio-group v-model="commentPagesType" class="custom-radio-group">
            <el-radio value="all" class="custom-radio-item">
              <span class="radio-label-text">全部评论</span>
            </el-radio>
            <el-radio value="pages" class="custom-radio-item">
              <span class="radio-label-text">前</span>
              <PageStepper v-model="formData.pages" label="主评论页数" :disabled="loading || isSubmitting || commentPagesType !== 'pages'" />
              <span class="range-unit">页</span>
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="">
          <div slot="label" class="c-label">子评论提取范围</div>
          <el-radio-group v-model="replyPagesType" class="custom-radio-group">
            <el-radio value="none" class="custom-radio-item">
              <span class="radio-label-text">不获取</span>
            </el-radio>
            <el-radio value="all" class="custom-radio-item">
              <span class="radio-label-text">全部评论</span>
            </el-radio>
            <el-radio value="pages" class="custom-radio-item">
              <span class="radio-label-text">前</span>
              <PageStepper v-model="replyPageCount" label="子评论页数" :disabled="loading || isSubmitting || replyPagesType !== 'pages'" />
              <span class="range-unit">页</span>
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <p v-if="props.dramaScope" class="comment-sort-help">{{ props.dramaScope === 'series' ? '仅获取整剧剧评及其回复，不包含各单集评论。' : '仅获取指定单集评论及其回复；整剧链接不能代替单集ID。' }}每条主评论的回复最多获取50页。</p>
        <el-form-item v-if="!props.dramaScope" label="">
          <div class="field-stack">
            <div class="c-label">评论排序</div>
            <el-select v-model="formData.sortType" aria-label="评论排序" aria-describedby="comment-sort-help" style="width: 100%">
              <el-option v-for="option in commentSortOptions" :key="option.value" :label="option.label" :value="option.value" />
            </el-select>
            <div id="comment-sort-help" class="comment-sort-help" aria-live="polite">
              <template v-if="commentSortPlatforms.length">
                <p>支持平台：{{ commentSortPlatforms.join('、') }}</p>
                <p>其余平台按默认顺序获取。</p>
              </template>
              <p v-else>各平台按自身默认顺序获取评论。</p>
            </div>
          </div>
        </el-form-item>

        <div class="section-heading output-heading"><span class="section-step">2</span><span>输出设置</span></div>
        <el-form-item label="">
          <div class="field-stack">
            <div class="c-label">输出到表格</div>
            <el-radio-group v-model="formData.radio" class="radio-block">
              <el-radio :value="1">新建表格</el-radio>
              <el-radio :value="2">使用现有表格</el-radio>
            </el-radio-group>
          </div>
        </el-form-item>
        <el-form-item v-if="formData.radio === 2" label="">
          <div slot="label" class="c-label">选择现有表格</div>
          <el-select v-model="formData.table_id" placeholder="请选择" style="width: 100%">
            <el-option v-for="tl in table_options" :key="tl.id" :label="tl.name" :value="tl.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="formData.radio === 2" label="" style="margin-top: 12px">
          <div class="c-label">数据写入方式</div>
          <el-radio-group v-model="formData.writeMode" class="radio-block" :disabled="!outputConfigReady">
            <el-radio v-for="item in writeModeOptions" :key="item.value" :value="item.value">
              {{ item.label }}
              <el-tooltip v-if="item.value === 'upsert'" effect="dark" placement="top">
                <template #content>按评论ID判断是否为同一条评论；已存在则更新，不存在则新增。</template>
                <img src="https://cdn.zhinizhushou.com/material/20250826/45c287c837d7c34626a8f441264db162.png" class="help-icon" />
              </el-tooltip>
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="" style="margin-top: 12px">
          <div class="field-selection-title">
            <div class="c-label">输出字段</div>
            <el-checkbox
              :model-value="isAllFieldsSelected"
              :indeterminate="isFieldsPartiallySelected"
              class="select-all-fields"
              @change="toggleAllFields"
            >
              全选
            </el-checkbox>
          </div>
          <el-checkbox-group v-model="selectedFieldKeys" class="field-checkbox-group">
            <el-checkbox
              v-for="field in FIELD_CONFIG"
              :key="field.key"
              :label="field.key"
              :disabled="field.required"
              class="field-checkbox-item"
            >
              {{ field.name }}
            </el-checkbox>
          </el-checkbox-group>
        </el-form-item>
        <div v-if="formData.radio === 2" class="mapping-accordion">
          <button type="button" class="mapping-accordion-trigger" :aria-expanded="mappingExpanded" @click="mappingExpanded = !mappingExpanded">
            <span class="mapping-accordion-label">字段映射 <span class="mapping-optional">（可选）</span><span class="mapping-status">{{ mappingStatus }}</span></span>
            <span class="mapping-chevron" :class="{ 'is-expanded': mappingExpanded }" aria-hidden="true"></span>
          </button>
          <div v-if="tableConfigLoadError" class="table-config-feedback sub-hint" role="status" aria-live="polite">
            <span>{{ tableConfigLoadError }}</span>
            <el-button link type="primary" @click="loadTargetFieldOptions(formData.table_id)">重试</el-button>
          </div>
          <div v-show="mappingExpanded" class="mapping-accordion-panel" :inert="!outputConfigReady ? '' : null" :aria-disabled="!outputConfigReady">
            <div v-if="tableConfigLoading" class="sub-hint">正在加载表格配置...</div>
            <template v-else-if="formData.table_id">
              <p class="mapping-note">同名字段将自动写入；不同名时请在下方指定目标列。未映射且没有同名列时，将自动新建同名列。</p>
              <div v-for="(mapping, index) in mappingDraft" :key="`${mapping.source_key}-${index}`" class="mapping-row">
                <el-select v-model="mapping.source_key" :disabled="!outputConfigReady" placeholder="选择输出字段" size="small">
                  <el-option v-for="field in getMappingSourceFields(index)" :key="field.key" :label="field.name" :value="field.key" :disabled="field.disabled" />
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
      </el-form>

      <p v-if="taskNotice" class="sub-hint">{{ taskNotice }}</p>
      <el-button
        class="commit-btn"
        :class="{ 'is-running': taskActionState === 'running' || taskActionState === 'stopping' }"
        :loading="taskActionState === 'submitting' || taskActionState === 'stopping' || taskActionState === 'clearing'"
        :disabled="taskActionState === 'submitting' || taskActionState === 'stopping' || taskActionState === 'clearing' || recoveryRequiresReopen"
        @click="handleTaskAction"
      >{{ feedback.endingMissingTarget?.value ? '正在结束任务…' : taskActionState === 'clearing' ? '执行中…' : taskActionState === 'submitting' ? '准备中…' : taskActionState === 'stopping' ? '正在停止…' : taskActionState === 'running' ? '停止任务' : recoveryRequiresReopen ? '请重新进入插件恢复' : taskActionState === 'recoverable' ? (feedback.missingTargetAction?.value ? '结束本次任务' : '恢复任务') : '立即执行' }}</el-button>
        <template v-if="taskActionState === 'recoverable' && feedback.endPausedAction?.value">
          <el-button class="append-end-write-btn" @click="resumeCommentTask('paused')">结束本次任务</el-button>
          <p class="sub-hint">已写入的数据会保留，未写入的结果将无法继续写入。</p>
        </template>
    </div>

    <TaskExecutionResult :result="latestExecutionResult" />

    <TaskFeedback :visible="toastVisible" :text="toastText" :kind="toastType" />
  </div>
</template>

<style scoped>
.sub-hint { margin: 8px 0; color: #86909c; font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.sub-page {
  min-height: 100vh;
  background: #fffcfc;
}
.sub-page-header {
  display: flex;
  align-items: center;
  padding: 12px 16px;
  background: #FFFFFF;
  border-bottom: 1px solid #E5E6EB;
  position: sticky;
  top: 0;
  z-index: 100;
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
  margin-right: 12px;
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
  font-size: 15px;
  font-weight: 600;
  color: #1D2129;
  line-height: 24px;
}
.form-card {
  margin: 16px;
  padding: 20px;
  background: #FFFFFF;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
  box-sizing: border-box;
}
.section-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 12px;
  color: #1D2129;
  font-size: 16px;
  font-weight: 500;
  line-height: 22px;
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
  font-size: 12px;
  font-weight: 600;
}
.group-label {
  margin-bottom: 8px;
  color: #4E5969;
  font-size: 14px;
  line-height: 20px;
}
.source-mode-radio {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
}
.source-mode-radio :deep(.el-radio) {
  margin-right: 0;
}
.source-mode-radio :deep(.el-radio__label) {
  padding-left: 8px;
  font-size: 14px;
}
.source-mode-radio :deep(.el-radio__input.is-checked:not(.is-disabled) .el-radio__inner) {
  border-color: #A8071A;
  background: #A8071A;
}
.source-mode-radio :deep(.el-radio:not(.is-disabled) .el-radio__label) {
  color: #1D2129;
}
.output-heading {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid #F0F1F3;
}
.form :deep(.el-form-item__label) {
  font-size: 14px;
  color: #1d2129;
  margin-bottom: 8px;
}
.form :deep(.el-form-item__content) {
  font-size: 14px;
}

.commit-btn { margin-top: 0; }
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
.comment-sort-help {
  margin-top: 8px;
  color: #646a73;
  font-size: 12px;
  line-height: 20px;
}
.comment-sort-help p {
  margin: 0;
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
  font-size: 14px;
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

.custom-radio-group .custom-stepper-input {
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

.range-unit {
  margin-left: 8px;
  color: #4E5969;
  font-size: 14px;
  white-space: nowrap;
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
.mapping-accordion-label { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px; font-size: 14px; font-weight: 500; line-height: 22px; }
.mapping-optional, .mapping-status { color: #86909C; font-size: 12px; font-weight: 400; }
.mapping-chevron { width: 8px; height: 8px; margin-right: 4px; border-right: 1.5px solid #86909C; border-bottom: 1.5px solid #86909C; transform: rotate(45deg) translateY(-2px); transition: transform 0.2s ease; }
.mapping-chevron.is-expanded { transform: rotate(225deg) translateY(-2px); }
.mapping-accordion-panel { padding: 0 0 12px; }
.mapping-note, .mapping-empty { margin: 0 0 12px; color: #86909C; font-size: 12px; line-height: 18px; }
.mapping-row { display: grid; grid-template-columns: minmax(0, 1fr) 12px minmax(0, 1fr) auto; gap: 4px; align-items: center; min-height: 44px; border-top: 1px solid #F0F1F3; }
.mapping-row :deep(.el-select__wrapper) { min-height: 36px; height: 36px; padding: 0 12px; border-radius: 6px; box-shadow: 0 0 0 1px #E5E6EB inset; }
.mapping-arrow { color: #86909C; text-align: center; }
.mapping-delete { min-width: 28px; padding: 4px; }
.mapping-actions { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.mapping-actions :deep(.el-button) { margin-left: 0; }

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
  font-size: 14px;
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

.field-checkbox-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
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
.sub-page { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.section-heading { font-size: 16px; font-weight: 500; line-height: 22px; }
.group-label, .c-label { margin-bottom: 8px; font-size: 14px; font-weight: 500; line-height: 20px; }
.source-mode-radio, .radio-block { display: flex; flex-wrap: wrap; gap: 16px; }
.source-mode-radio :deep(.el-radio), .radio-block :deep(.el-radio) { min-height: 28px; margin-right: 0; }
.custom-radio-group { gap: 8px; }
.sub-page :deep(.el-radio__label), .sub-page :deep(.el-checkbox__label) { font-family: inherit; font-size: 14px; font-weight: 400; line-height: 20px; }

</style>
