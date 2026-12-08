<script setup>
import TaskExecutionResult from './TaskExecutionResult.vue';
import { useTaskExecutionResult } from '../composables/useTaskExecutionResult.mjs';
import { extractHttpUrls, parseManualUrls as parseDelimitedUrls } from '../utils/sourceLinks.mjs';
import { createProductDetailFields, buildProductDetailRequest } from '../utils/productDetail.mjs';
import { nextTableName } from '../utils/tableNames.mjs';
import { readRecordIds, readSourceRows } from '../utils/sourceTableRows.mjs';
import { resolveWritableField } from "../utils/tableFields.js";
import TaskFeedback from "./TaskFeedback.vue";
import { useTaskFeedback } from "../composables/useTaskFeedback.mjs";
import { createTableConfigSaver, parseTableConfigList } from '@/utils/tableOutputConfig.mjs';
import InputFilterEditor from './InputFilterEditor.vue';
import { cloneInputFilter, prepareInputFilter, filterRecordIds } from '@/utils/inputFilter.mjs';
import { bitable, DateFormatter, FieldType, NumberFormatter } from "@lark-base-open/js-sdk";
import { ref, onMounted, onUnmounted, watch, computed, nextTick } from "vue";
import { ElMessage } from "element-plus";
import request, { buildFeishuApiPath, buildFeishuApiUrl, feishuRequest } from '@/utils/request';

const emit = defineEmits(['back']);

const props = defineProps({
  api_key: String,
  productDetail: Boolean,
})

const TASK_PLUGIN_TYPE = props.productDetail ? 'product_detail' : 'video_data';
const detailSubject = props.productDetail ? '商品' : '作品';
const TASK_API_PATH = buildFeishuApiPath('/v1/feishu/schedule/tasks');
const TABLE_CONFIG_API_PATH = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-config');
const TABLE_CONFIGS_API_PATH = buildFeishuApiPath('/v1/feishu/profile-fetch/table-output-configs');
const formData = ref({
  mode: 'table',
  targetType: 'current',
  videoLinkFieldId: '',
  inputFilter: null,
  scope: 'n', // 'all' | 'selected' | 'n'
  rowCount: 5,
  manualUrls: '',
  targetTableId: '',
  writeMode: 'upsert',
  executionMode: 'immediate'
});
const MANUAL_TABLE_BASE_NAME = `${detailSubject}详情获取`;
const ATTACHMENT_DOWNLOAD_TIMEOUT = 30000;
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
  return {
    value,
    label: `每 ${value}`,
  };
});

const httpToHttps = (url) => {
  if (typeof url === 'string') {
    return url.replace(/^http:\/\//i, 'https://');
  }
  return url;
};

const FIELD_CONFIG = typeof props !== 'undefined' && props.productDetail
  ? createProductDetailFields({ FieldType, DateFormatter, NumberFormatter }) : [
  { key: "nickname", name: "作者名称", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.nickname ?? "" },
  { key: "uid", name: "作者账号", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.uid ?? "" },
  { key: "user_id", name: "作者ID", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.user_id ?? "" },
  { key: "profile_url", name: "作者主页链接", type: FieldType.Url, defaultSelected: true, getValue: (item) => item?.profile_url ?? "" },
  { key: "avatar", name: "作者头像", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.avatar ?? "" },
  { key: "social_type", name: "平台", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.social_type ?? "" },
  { key: "ip_location", name: "IP属地", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.ip_location ?? "" },
  { key: "social_id", name: "作品ID", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.social_id ?? "" },
  { key: "note_type", name: "作品类型", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.note_type ?? "" },
  { key: "title", name: "标题", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.title ?? "" },
  { key: "content", name: "正文", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.content ?? "" },
  { key: "caption", name: "标签", legacyNames: ["标签文本"], type: FieldType.MultiSelect, defaultSelected: true, getValue: (item) => item?.caption ?? "" },
  { key: "duration", name: "视频时长", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.duration == null ? null : Number(item?.duration) || 0 },
  { key: "view_count", name: "播放量", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => item?.view_count == null ? null : Number(item.view_count) || 0 },
  { key: "digg_count", name: "点赞数", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.digg_count == null ? null : Number(item?.digg_count) || 0 },
  { key: "coin_count", name: "投币数", hint: "仅B站", type: FieldType.Number, defaultSelected: false, formatter: NumberFormatter.INTEGER, getValue: (item) => item?.coin_count == null ? null : Number(item.coin_count) || 0 },
  { key: "comment_count", name: "评论数", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.comment_count == null ? null : Number(item?.comment_count) || 0 },
  { key: "collect_count", name: "收藏数", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.collect_count == null ? null : Number(item?.collect_count) || 0 },
  { key: "share_count", name: "分享数", type: FieldType.Number, defaultSelected: true, formatter: NumberFormatter.INTEGER, getValue: (item) => ["facebook", "dewu"].includes(item?.social_type) && item?.share_count == null ? null : Number(item?.share_count) || 0 },
  { key: "note_url", name: "作品链接", type: FieldType.Url, defaultSelected: true, getValue: (item) => item?.note_url ?? "" },
  { key: "origin_cover", name: "封面链接", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.origin_cover ?? "" },
  { key: "origin_cover_attachment", name: "封面附件", type: FieldType.Attachment, defaultSelected: true, getUrls: (item) => (item?.origin_cover && typeof item.origin_cover === 'string') ? [httpToHttps(item.origin_cover)] : [], getFileName: () => 'cover' },
  { key: "download_addr", name: "下载链接", type: FieldType.Text, defaultSelected: true, getValue: (item) => item?.download_addr ?? "" },
  { key: "t_create", name: "发布时间", type: FieldType.DateTime, defaultSelected: true, dateFormat: DateFormatter.DATE_TIME, getValue: (item) => (item?.t_create == null || item.t_create === '' ? null : new Date(item.t_create).getTime()) },
  { key: "update_time", name: "更新时间", type: FieldType.DateTime, defaultSelected: true, dateFormat: DateFormatter.DATE_TIME, getValue: (item) => (item?.update_time == null || item.update_time === '' ? null : new Date(item.update_time).getTime()) },
  { key: "ctime", name: "提取时间", type: FieldType.DateTime, defaultSelected: true, dateFormat: DateFormatter.DATE_TIME, getValue: (item) => (item?.ctime == null || item.ctime === '' ? null : new Date(item.ctime).getTime()) },
];
const FIELD_SELECTION_STORAGE_KEY = props.productDetail ? 'product_detail_selected_fields_v1' : 'video_data_selected_fields_v2';
const FIELD_TYPE_NAME = {
  [FieldType.Text]: '文本',
  [FieldType.Number]: '数字',
  [FieldType.SingleSelect]: '单选',
  [FieldType.MultiSelect]: '多选',
  [FieldType.DateTime]: '日期时间',
  [FieldType.Url]: '链接',
  [FieldType.Attachment]: '附件',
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

const getAllowedFieldTypes = (config) => {
  if (config.key === 'note_url' || config.key === 'profile_url' || config.key === 'cover_url' || config.key === 'product_url') {
    return [FieldType.Url, FieldType.Text];
  }
  if (config.type === FieldType.Number) {
    return [FieldType.Number, FieldType.Text];
  }
  if (config.key === 'extract_time') {
    return [FieldType.DateTime, FieldType.Text];
  }
  if (config.name === '作者名称' || config.name === '平台') {
    return [FieldType.Text, FieldType.SingleSelect];
  }
  if (config.key === 'caption') {
    return [FieldType.Text, FieldType.MultiSelect];
  }
  return [config.type];
};

const isFieldTypeCompatible = (fieldType, config) => {
  return getAllowedFieldTypes(config).includes(fieldType);
};

const getExpectedFieldTypeName = (config) => {
  return getAllowedFieldTypes(config)
    .map(type => FIELD_TYPE_NAME[type] || type)
    .join(' / ');
};

const ensureOption = (optionsRef, option) => {
  if (!option?.id) {
    return;
  }

  if (!optionsRef.value.some(item => item.id === option.id)) {
    optionsRef.value = [...optionsRef.value, option];
  }
};

const getRepeatTypeLabel = (value) => {
  const normalizedValue = value === 'once' ? 'none' : value;
  return REPEAT_TYPE_OPTIONS.find(item => item.value === normalizedValue)?.label || value || '-';
};

const normalizeRepeatType = (value) => {
  return value === 'once' ? 'none' : (value || 'none');
};

const getFreqUnitLabel = (value) => {
  return FREQ_UNIT_OPTIONS.find(item => item.value === value)?.label || value || '';
};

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

const normalizeTagTextValue = (value, fieldType) => {
  if (fieldType === FieldType.MultiSelect) {
    // 多选字段的 createCell 需要可迭代值，空标签使用 [] 清空。
    if (Array.isArray(value)) {
      const tags = value
        .map(item => typeof item === 'string' ? item.trim() : '')
        .filter(Boolean);
      return tags;
    }

    if (typeof value === 'string') {
      const tags = value
        .split(/\s+/)
        .map(item => item.trim())
        .filter(Boolean);
      return tags;
    }

    return [];
  }

  if (Array.isArray(value)) {
    return value
      .map(item => typeof item === 'string' ? item.trim() : '')
      .filter(Boolean)
      .join(' ');
  }

  return value ?? '';
};

const normalizeFieldValue = (value, config, fieldType) => {
  if ((fieldType === FieldType.Number || fieldType === FieldType.DateTime) && (value == null || value === '')) return null;
  if (config.type === FieldType.Number && fieldType === FieldType.Text) {
    return String(value ?? '');
  }
  if (config.key === 'extract_time' && fieldType === FieldType.Text) {
    // 商品接口时间按 UTC+8 解析；文本列保持同一北京时间，不依赖浏览器时区。
    return value == null ? '' : new Date(value + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  }

  if ((config.name === '作者名称' || config.name === '平台') && fieldType === FieldType.SingleSelect) {
    return value ? value : null;
  }

  if (config.key === 'caption') {
    return normalizeTagTextValue(value, fieldType);
  }

  return value;
};

const getFinalFileName = (url, baseName, index, total) => {
  const extMatch = url.match(/\.([a-zA-Z0-9]{2,4})(?:\?|$)/);
  const ext = extMatch ? `.${extMatch[1]}` : '.jpg';
  const name = total > 1 ? `${index + 1}_${baseName}` : baseName;
  return `${name}${ext}`;
};

const getFileBaseName = (fileName) => {
  return fileName.replace(/\.[a-zA-Z0-9]{2,5}$/, '');
};

const getExtensionFromBlobType = (type) => {
  const normalizedType = String(type || '').split(';')[0].trim().toLowerCase();
  const typeMap = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/heic': '.heic',
    'image/heif': '.heic',
    'video/mp4': '.mp4',
  };
  return typeMap[normalizedType] || '';
};

const shouldUseJpgExtension = (url, config, item) => {
  if (config.key !== 'origin_cover_attachment') {
    return false;
  }

  const socialType = String(item?.social_type || '').trim().toLowerCase();
  if (socialType !== 'instagram') {
    return false;
  }

  return /[?&]stp=([^&]*dst-jpg[^&]*)/i.test(url);
};

const normalizeFinalFileName = (url, finalName, blob, config, item) => {
  const ext = getExtensionFromBlobType(blob.type) || (shouldUseJpgExtension(url, config, item) ? '.jpg' : '');
  if (!ext) {
    return finalName;
  }

  return `${getFileBaseName(finalName)}${ext}`;
};

const getCoverImageMode = (item, config) => {
  if (config.key !== 'origin_cover_attachment') return '';
  const platform = String(item?.social_type || '').trim().toLowerCase();
  return ['xhs', 'dewu'].includes(platform) ? `${platform}_cover` : '';
};

const buildProxyDownloadUrl = (url, fileName, imageMode = '') => {
  const params = new URLSearchParams({
    url,
    file_name: fileName,
  });
  if (imageMode) params.set('image_mode', imageMode);
  return buildFeishuApiUrl(`${buildFeishuApiPath('/v1/feishu/xhs_download_proxy')}?${params.toString()}`);
};

const shouldUseProxyFirst = (item, config) => {
  if (config.key !== 'origin_cover_attachment') {
    return false;
  }

  return !!getCoverImageMode(item, config) || String(item?.social_type || '').trim().toLowerCase() === 'instagram';
};

const fetchAttachmentResponse = async (requestUrl, useProxy, signal) => {
  const options = {
    signal,
    ...(useProxy ? { headers: { authorization: `Bearer ${props.api_key}` } } : {}),
  };
  const response = await fetch(requestUrl, options);
  if (!response.ok) {
    throw new Error(`下载失败: HTTP ${response.status}`);
  }
  return response;
};

const downloadAttachmentAsFile = async (url, finalName, config, item) => {
  const proxyUrl = buildProxyDownloadUrl(url, finalName, getCoverImageMode(item, config));
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), ATTACHMENT_DOWNLOAD_TIMEOUT);

  const downloadFile = async (requestUrl, useProxy) => {
    const response = await fetchAttachmentResponse(requestUrl, useProxy, controller.signal);
    const blob = await response.blob();
    const normalizedName = normalizeFinalFileName(url, finalName, blob, config, item);
    return new File([blob], normalizedName, { type: blob.type || 'application/octet-stream' });
  };

  try {
    if (shouldUseProxyFirst(item, config)) {
      return await downloadFile(proxyUrl, true);
    }

    try {
      return await downloadFile(url, false);
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`附件下载超时（${ATTACHMENT_DOWNLOAD_TIMEOUT / 1000} 秒）`);
      }
      return await downloadFile(proxyUrl, true);
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`附件下载超时（${ATTACHMENT_DOWNLOAD_TIMEOUT / 1000} 秒）`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
};

const getAttachmentUrls = (config, item) => {
  let urls = config.getUrls?.(item) || [];
  if (typeof urls === 'string') {
    urls = [urls];
  }
  if (!Array.isArray(urls)) {
    return [];
  }
  return urls
    .filter(url => url && typeof url === 'string')
    .map(url => httpToHttps(url));
};

const createAttachmentFiles = async (config, item) => {
  const urls = getAttachmentUrls(config, item);
  if (urls.length === 0) {
    return [];
  }

  const results = await Promise.allSettled(
    urls.map((url, index) => {
      const baseName = config.getFileName?.(item) || 'attachment';
      const finalName = getFinalFileName(url, baseName, index, urls.length);
      return downloadAttachmentAsFile(url, finalName, config, item);
    })
  );

  return results
    .filter(result => {
      if (result.status === 'rejected') {
        console.warn('附件上传失败，继续写入其他字段:', result.reason);
        return false;
      }
      return true;
    })
    .map(result => result.value)
    .filter(Boolean);
};

const fieldOptions = ref([]);
const tableOptions = ref([]);
const fieldListLoading = ref(false);
const linkFieldContext = { tableId: '', viewId: '', fieldName: '', pendingSelection: null };
let unsubscribeSelectionChange = null;
const loading = ref(false);
const stopRequested = ref(false);
const taskFeedback = useTaskFeedback();
const executionResult = useTaskExecutionResult({ inputUnit: '条', outputUnit: props.productDetail ? '商品' : '作品' });
const latestExecutionResult = executionResult.result;
const { toastVisible, toastText, toastType, taskNotice, noticeRequiresReopen } = taskFeedback;
const selectedFieldKeys = ref([]);
const fieldSelectionReady = ref(false);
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
  if (!['existing', 'current'].includes(config.targetType)) return true;
  const targetId = config.targetType === 'existing' ? config.targetTableId
    : config.sourceTableId || config.resolvedTargetTableId || mainOutputTableId.value;
  return !!targetId && taskOutputTableId.value === targetId;
});
const fieldReadRequests = new WeakMap();
const mappingDraft = ref([]);
const mappingExpanded = ref(false);
const tableConfigLoading = ref(false);
const tableConfigsLoaded = ref(false);
const tableConfigsReadId = ref(0);
const tableConfigSaving = ref(false);
const tableConfigSaves = new Map();
const tableConfigApplying = ref(false);
const outputConfigReady = computed(() => tableConfigsLoaded.value && !tableConfigLoading.value && !tableConfigApplying.value && !!mainOutputTableId.value && (formData.value.targetType !== 'existing' || mainOutputTableId.value === formData.value.targetTableId));
const tableConfigSaveStatus = ref('');

const getDefaultSelectedFieldKeys = () => FIELD_CONFIG
  .filter(field => field.defaultSelected)
  .map(field => field.key);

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
  targetType: 'current',
  videoLinkFieldId: '',
  inputFilter: null,
  scope: 'n',
  rowCount: 5,
  manualUrls: '',
  targetTableId: '',
  writeMode: 'upsert',
  fieldMappings: [],
  selectedFieldKeys: getDefaultSelectedFieldKeys(),
  sourceTableId: '',
  sourceTableName: '',
  sourceViewId: '',
  sourceViewName: '',
  resolvedTargetTableId: '',
  resolvedTargetTableName: '',
  videoLinkFieldName: '',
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

const syncMainFormToTaskForm = () => {
  if (taskDialogVisible.value) return;
  taskDialogForm.value = {
    ...taskDialogForm.value,
    mode: formData.value.mode,
    targetType: formData.value.targetType,
    videoLinkFieldId: formData.value.videoLinkFieldId,
    inputFilter: cloneInputFilter(formData.value.inputFilter),
    scope: formData.value.scope,
    rowCount: formData.value.rowCount,
    manualUrls: formData.value.manualUrls,
    targetTableId: formData.value.targetTableId,
    writeMode: formData.value.writeMode,
    fieldMappings: cloneFieldMappings(mappingDraft.value),
    selectedFieldKeys: [...selectedFieldKeys.value],
  };
};

const cloneFieldMappings = (mappings = []) => mappings.map(item => ({ ...item }));
const getMappingSourceFields = (mappings, index, selectedKeys) => {
  const usedSourceKeys = new Set(
    mappings
      .filter((item, itemIndex) => itemIndex !== index && item?.source_key)
      .map(item => item.source_key)
  );

  return FIELD_CONFIG
    .filter(field => selectedKeys.includes(field.key))
    .map(field => ({ ...field, disabled: usedSourceKeys.has(field.key) }));
};

const getMappingTargetFields = (mappings, index, fields = tableFieldOptions.value) => {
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

const mappingSourceFields = (index) => getMappingSourceFields(
  mappingDraft.value,
  index,
  selectedFieldKeys.value
);

const taskMappingSourceFields = (index) => getMappingSourceFields(
  taskDialogForm.value.fieldMappings,
  index,
  taskDialogForm.value.selectedFieldKeys
);
const mappingStatus = computed(() => {
  if (formData.value.mode === 'table') {
    const count = mappingDraft.value.filter(item => item.source_key && item.target_field_id).length;
    return count ? `已设置 ${count} 项映射` : '尚未设置自定义映射';
  }
  if (!formData.value.targetTableId) return '选择目标表格后可设置';
  const count = mappingDraft.value.filter(item => item.source_key && item.target_field_id).length;
  return count ? `已设置 ${count} 项映射` : '尚未设置自定义映射';
});
const getTableConfig = (tableId) => tableOutputConfigs.value[tableId] || { write_mode: 'upsert', field_mappings: [] };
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
const loadTableOutputConfigs = async ({ throwOnError = false } = {}) => {
  const requestId = ++tableConfigsReadId.value;
  tableConfigsLoaded.value = false;
  if (!props.api_key) return;
  tableConfigLoading.value = true;
  try {
    const baseId = (await bitable.base.getSelection()).baseId || '';
    const response = await feishuRequest({ url: TABLE_CONFIGS_API_PATH, method: 'get', headers: { authorization: `Bearer ${props.api_key}` }, params: { plugin_type: TASK_PLUGIN_TYPE, base_id: baseId } });
    if (requestId !== tableConfigsReadId.value) return false;
    if (response.data?.sta !== 0) throw new Error(response.data?.msg || '读取输出表配置失败');
    const data = response.data?.data || response.data || {};
    const list = parseTableConfigList(data);
    tableOutputConfigs.value = Object.fromEntries(list.filter(item => item?.target_table_id).map(item => [item.target_table_id, item]));
    tableConfigsLoaded.value = true;
    return true;
  } catch (error) {
    if (requestId !== tableConfigsReadId.value) return false;
    if (throwOnError) throw error;
    console.error('读取目标表配置失败:', error);
    ElMessage({ plain: true, message: error.message || '读取输出表配置失败', type: 'error', duration: 5000 });
  } finally { if (requestId === tableConfigsReadId.value) tableConfigLoading.value = false; }
};
const applyTableConfig = async (tableId) => {
  const requestId = ++mainConfigReadId.value;
  mainOutputTableId.value = '';
  if (!tableConfigsLoaded.value) return;
  tableConfigApplying.value = true;
  try {
    const config = tableConfigSaves.get(tableId)?.config || getTableConfig(tableId);
    formData.value.writeMode = config.write_mode || 'upsert';
    mappingDraft.value = cloneFieldMappings(config.field_mappings || []);
    mainOutputTableId.value = tableId;
    await loadTargetFieldOptions(tableId);
  } finally { if (requestId === mainConfigReadId.value) tableConfigApplying.value = false; }
};
const loadCurrentTableOutputConfig = async () => {
  const requestId = ++mainConfigReadId.value;
  try {
    const table = await bitable.base.getActiveTable();
    if (requestId !== mainConfigReadId.value || formData.value.targetType !== 'current') return;
    await applyTableConfig(table.id);
  } catch (error) {
    if (requestId !== mainConfigReadId.value) return;
    tableFieldOptions.value = [];
    mappingDraft.value = [];
    console.error('读取当前表格输出配置失败:', error);
  }
};
const ensureMainTableOutputConfig = async (sourceTable = null) => {
  if (!['existing', 'current'].includes(formData.value.targetType)) return;
  const tableId = formData.value.targetType === 'current' ? sourceTable.id : formData.value.targetTableId;
  const needsApply = !tableConfigsLoaded.value || mainOutputTableId.value !== tableId;
  if (!tableConfigsLoaded.value) await loadTableOutputConfigs({ throwOnError: true });
  if (!tableConfigsLoaded.value) throw new Error('输出表配置尚未加载完成，请重试');
  if (needsApply) await applyTableConfig(tableId);
  return needsApply;
};
const loadTaskTableOutputConfig = async (tableId) => {
  const requestId = ++taskConfigReadId.value;
  const pendingConfig = tableConfigSaves.get(tableId)?.config;
  taskOutputTableId.value = '';
  taskOutputLoading.value = false;
  taskOutputError.value = '';
  if (!tableId) {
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
    taskDialogForm.value.fieldMappings = cloneFieldMappings(config.field_mappings || []);
    taskOutputTableId.value = tableId;
  } catch (error) {
    if (requestId !== taskConfigReadId.value) return;
    taskOutputError.value = error.message || '读取输出表配置失败';
  } finally {
    if (requestId === taskConfigReadId.value) taskOutputLoading.value = false;
  }
};
const persistTableOutputConfig = createTableConfigSaver(async (config) => {
  tableConfigSaving.value = true;
  tableConfigSaveStatus.value = '保存中';
  try {
    const payload = {
      plugin_type: TASK_PLUGIN_TYPE,
      base_id: (await bitable.base.getSelection()).baseId || '',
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
  if (!['existing', 'current'].includes(source.targetType)) return true;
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
      source_name: FIELD_CONFIG.find(field => field.key === item.source_key)?.name || item.source_name || '',
      target_field_name: targetFields.find(field => field.id === item.target_field_id)?.name || item.target_field_name || '',
      target_field_type: targetFields.find(field => field.id === item.target_field_id)?.type ?? item.target_field_type,
    })),
  };
  const saving = persistTableOutputConfig(config);
  tableConfigSaves.set(targetTableId, { saving, config: { write_mode: config.writeMode, field_mappings: config.fieldMappings } });
  try { return await saving; }
  finally { if (tableConfigSaves.get(targetTableId)?.saving === saving) tableConfigSaves.delete(targetTableId); }
};

const saveMainTableOutputConfig = () => {
  if (!tableConfigsLoaded.value || tableConfigApplying.value || taskDialogVisible.value || !mainOutputTableId.value) return;
  const targetMatches = formData.value.targetType === 'current'
    || (formData.value.targetType === 'existing' && mainOutputTableId.value === formData.value.targetTableId);
  if (!targetMatches) return;
  if (mappingDraft.value.some(item => !item.source_key || !item.target_field_id)) return;
  void saveTableOutputConfig().catch(error => console.error('保存输出表配置失败:', error));
};

const getActiveFieldConfigs = (keys = selectedFieldKeys.value) => FIELD_CONFIG.filter(field =>
  keys.includes(field.key)
);

const getWriteFieldConfigs = (keys = selectedFieldKeys.value, writeMode = formData.value.writeMode) => {
  const fields = getActiveFieldConfigs(keys);
  if (writeMode === 'upsert') {
    for (const key of (typeof props !== 'undefined' && props.productDetail ? ['product_id'] : ['social_type', 'social_id'])) {
      const config = FIELD_CONFIG.find(field => field.key === key);
      if (config && !fields.some(field => field.key === key)) {
        fields.push(config);
      }
    }
  }
  return fields;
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
    selectedFieldKeys.value = validKeys.length > 0 ? validKeys : defaultKeys;
  } catch (error) {
    console.error('读取字段勾选状态失败:', error);
    selectedFieldKeys.value = defaultKeys;
  }
};

const saveSelectedFieldKeys = async (keys) => {
  try {
    await bitable.bridge.setData(FIELD_SELECTION_STORAGE_KEY, [...keys]);
  } catch (error) {
    console.error('保存字段勾选状态失败:', error);
  }
};

const getFieldListByType = async ({ silent = false, selection = null, matchName } = {}) => {
  const requestId = Symbol();
  fieldReadRequests.set(fieldOptions, requestId);
  fieldListLoading.value = true;
  const config = taskDialogVisible.value ? taskDialogForm.value : formData.value;
  try {
    const savedSource = !selection && taskDialogVisible.value && taskDialogMode.value === 'edit'
      ? taskDialogForm.value : null;
    const tableId = selection?.tableId || savedSource?.sourceTableId;
    const viewId = selection?.viewId || savedSource?.sourceViewId;
    const table = tableId
      ? await bitable.base.getTableById(tableId)
      : await bitable.base.getActiveTable();
    const view = viewId
      ? await table.getViewById(viewId)
      : await table.getActiveView();
    // 视图字段元数据按列顺序返回，数据表字段列表不保证与视图顺序一致。
    const fieldList = await view.getFieldMetaList();
    if (fieldReadRequests.get(fieldOptions) !== requestId
      || config !== (taskDialogVisible.value ? taskDialogForm.value : formData.value)) return;

    const urlFieldList = fieldList.filter(item =>
      item.type === FieldType.Url || item.type === FieldType.Text
    );

    fieldOptions.value = urlFieldList.map(field => ({
      id: field.id,
      name: field.name
    }));
    if (!savedSource) {
      if (matchName !== undefined) {
        const matches = fieldOptions.value.filter(field => field.name === matchName);
        config.videoLinkFieldId = matches.length === 1 ? matches[0].id : '';
      } else if (!fieldOptions.value.some(field => field.id === config.videoLinkFieldId)) {
        config.videoLinkFieldId = '';
      }
      if (typeof props !== 'undefined' && props.productDetail && !config.videoLinkFieldId) {
        const productLinks = fieldOptions.value.filter(field => field.name === '商品链接');
        if (productLinks.length === 1) config.videoLinkFieldId = productLinks[0].id;
      }
      linkFieldContext.tableId = table.id;
      linkFieldContext.viewId = view.id || viewId || '';
      linkFieldContext.fieldName = fieldOptions.value.find(field => field.id === config.videoLinkFieldId)?.name || '';
    }
  } catch (error) {
    if (fieldReadRequests.get(fieldOptions) !== requestId
      || config !== (taskDialogVisible.value ? taskDialogForm.value : formData.value)) return;
    console.error('获取字段列表失败:', error);
    fieldOptions.value = [{ id: 'nodata', name: '获取字段列表失败' }];
    if (!(taskDialogVisible.value && taskDialogMode.value === 'edit')) config.videoLinkFieldId = '';
    if (!silent) {
      ElMessage({ plain: true, message: '当前未在数据表页面，无法读取字段信息。请先打开目标数据表，再重试操作。', type: 'error', duration: 5000 });
    }
  } finally {
    if (fieldReadRequests.get(fieldOptions) === requestId) fieldListLoading.value = false;
  }
};

const handleSourceSelectionChange = ({ data: selection }) => {
  if (!selection) return;
  if (selection.tableId === linkFieldContext.tableId && selection.viewId === linkFieldContext.viewId) {
    linkFieldContext.pendingSelection = null;
    return;
  }
  // 执行中的源表已固定；编辑旧任务时也不能改成飞书当前表。
  if (loading.value || taskDialogLoading.value || (taskDialogVisible.value && taskDialogMode.value === 'edit')) {
    linkFieldContext.pendingSelection = selection;
    return;
  }
  linkFieldContext.pendingSelection = null;
  const tableChanged = selection.tableId !== linkFieldContext.tableId;
  const config = taskDialogVisible.value ? taskDialogForm.value : formData.value;
  const fieldName = fieldOptions.value.find(field => field.id === config.videoLinkFieldId)?.name || linkFieldContext.fieldName;
  linkFieldContext.tableId = selection.tableId;
  linkFieldContext.viewId = selection.viewId;
  linkFieldContext.fieldName = fieldName;
  config.videoLinkFieldId = '';
  fieldOptions.value = [];
  fieldReadRequests.delete(fieldOptions);
  fieldListLoading.value = false;
  if (selection.tableId) {
    void getFieldListByType({ silent: true, selection, matchName: fieldName });
  }
  if (tableChanged && !taskDialogVisible.value && formData.value.mode === 'table' && formData.value.targetType === 'current') {
    mainOutputTableId.value = '';
    if (selection.tableId) void applyTableConfig(selection.tableId);
  }
};

const handleLinkFieldDropdownVisibleChange = (visible) => {
  if (visible && !loading.value && !taskDialogLoading.value) {
    getFieldListByType({ silent: true });
  }
};

const loadTableOptions = async () => {
  try {
    const tableList = await bitable.base.getTableList();
    tableOptions.value = await Promise.all(
      tableList.map(async (table) => ({
        id: table.id,
        name: await table.getName()
      }))
    );
  } catch (error) {
    console.error('获取表格列表失败:', error);
    tableOptions.value = [];
    ElMessage({ plain: true, message: '获取表格列表失败，请稍后重试', type: 'error', duration: 5000 });
  }
};

const getTableNameById = async (tableId) => {
  if (!tableId) return '';

  const matched = tableOptions.value.find(item => item.id === tableId);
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

const getFieldCandidateNames = (config) => [config.name, ...(config.legacyNames || [])];

const resolveFieldMetaByConfig = (fieldMetaMap, config) => {
  for (const candidateName of getFieldCandidateNames(config)) {
    const fieldMeta = fieldMetaMap.get(candidateName);
    if (fieldMeta) {
      return {
        matchedName: candidateName,
        fieldMeta
      };
    }
  }

  return null;
};

const parseManualUrls = (text) => {
  if (!text || typeof text !== 'string') {
    return [];
  }

  const urls = extractHttpUrls(text);
  return urls.length ? urls : parseDelimitedUrls(text);
};

const createSequentialTable = async (baseTableName) => {
  const existingTables = await bitable.base.getTableMetaList();
  const name = nextTableName(baseTableName, existingTables.map(table => table.name));
  return await bitable.base.addTable({ name });
};

const createManualTargetTable = async () => {
  const tableMeta = await createSequentialTable(MANUAL_TABLE_BASE_NAME);
  const tableId = tableMeta.tableId || tableMeta.id;
  if (!tableId) {
    throw new Error('创建新表格失败');
  }
  return tableId;
};

const resolveTargetTableId = async (targetType, activeFieldConfigs, fieldMappings = [], onProgress = null) => {
  if (targetType === 'new') {
    onProgress?.('正在创建目标表...');
    const tableId = await createManualTargetTable();
    await setupNewTableFields(tableId, activeFieldConfigs, onProgress);
    onProgress?.('正在切换到目标表...');
    await bitable.ui.switchToTable(tableId);
    return tableId;
  }

  if (targetType === 'existing') {
    const tableId = formData.value.targetTableId;
    const fieldNameToId = await validateAndAddFields(tableId, activeFieldConfigs, fieldMappings, onProgress);
    if (!fieldNameToId) {
      return null;
    }
    return tableId;
  }

  return null;
};

const getRecordIdListByScope = (table, scope, rowCount) =>
  readRecordIds(table, scope, rowCount, ElMessage);

const validateAndAddFields = async (tableId, activeFieldConfigs, fieldMappings = [], onProgress = null) => {
  try {
    if (fieldMappings.some(item => !item.source_key || !item.target_field_id)) throw new Error('请完成字段映射，或删除未完成的映射');
    onProgress?.('正在检查目标表字段...');
    console.log('开始验证和添加字段...');
    const table = tableId
      ? await bitable.base.getTableById(tableId)
      : await bitable.base.getActiveTable();
    console.log('获取到table对象:', table);
    const fieldList = await table.getFieldList();
    console.log('获取到fieldList:', fieldList.length);
    const fieldMetaMap = new Map();

  for (const field of fieldList) {
    const name = await field.getName();
    fieldMetaMap.set(name, { id: field.id, type: await field.getType() });
  }

  const explicitMappings = new Map(fieldMappings
    .filter(mapping => mapping?.source_key && mapping?.target_field_id)
    .map(mapping => [mapping.source_key, mapping.target_field_id]));
  for (const config of activeFieldConfigs) {
    const targetFieldId = explicitMappings.get(config.key);
    if (!targetFieldId) continue;
    const targetField = fieldList.find(field => field.id === targetFieldId);
    if (!targetField) {
      throw new Error(`字段"${config.name}"映射的目标字段不存在，请重新选择目标字段后重试`);
    }
    fieldMetaMap.set(config.name, { id: targetField.id, type: await targetField.getType() });
  }

  console.log('当前表格字段:', Object.fromEntries(fieldMetaMap));

  const missingFields = [];
  const typeMismatchFields = [];

  // 先验证所有字段
  for (const config of activeFieldConfigs) {
    const fieldMeta = fieldMetaMap.get(config.name);

    const matchedField = resolveFieldMetaByConfig(fieldMetaMap, config);

    if (!matchedField) {
      missingFields.push(config);
    } else if (!isFieldTypeCompatible(matchedField.fieldMeta.type, config)) {
      typeMismatchFields.push({
        name: matchedField.matchedName,
        expected: getExpectedFieldTypeName(config),
        actual: matchedField.fieldMeta.type
      });
    }
  }

  console.log('缺失字段:', missingFields.map(f => f.name));
  console.log('类型不匹配字段:', typeMismatchFields);

  // 如果有类型不匹配的字段，提示错误并返回 null
  if (typeMismatchFields.length > 0) {
    const errorMsg = typeMismatchFields
      .map(f => `输出字段"${f.name}" 类型不匹配，仅支持${f.expected}类型，请修正目标字段类型后重试`)
      .join('；');
    if (loading.value) throw new Error(errorMsg);
    ElMessage({ plain: true, message: errorMsg, type: 'error', duration: 8000 });
    return null;
  }

  const ensureFieldDisplayConfig = async (fieldId, fieldConfig) => {
    if (!fieldId || (!fieldConfig.formatter && !fieldConfig.dateFormat)) {
      return;
    }

    const { field, fieldType } = await resolveWritableField(table, await table.getFieldById(fieldId));

    if (fieldConfig.formatter && fieldType === FieldType.Number) {
      await field.setFormatter(fieldConfig.formatter);
    }

    if (fieldConfig.dateFormat && fieldType === FieldType.DateTime) {
      await field.setDateFormat(fieldConfig.dateFormat);
    }
  };

  for (const config of activeFieldConfigs) {
    const matchedField = resolveFieldMetaByConfig(fieldMetaMap, config);
    if (!matchedField) {
      continue;
    }

    try {
      await ensureFieldDisplayConfig(matchedField.fieldMeta.id, config);
    } catch (error) {
      console.error(`设置字段 ${config.name} 格式失败:`, error);
    }
  }

  // 添加缺失字段
    if (missingFields.length) {
      onProgress?.(`正在创建字段（共 ${missingFields.length} 个）...`);
    }
    let createdFieldCount = 0;
    for (const fieldConfig of missingFields) {
      try {
        onProgress?.(`正在创建字段 ${createdFieldCount + 1}/${missingFields.length}：${fieldConfig.name}...`);
        console.log(`正在添加字段: ${fieldConfig.name}, 类型: ${fieldConfig.type}`);
        const addFieldResult = await table.addField({
          type: fieldConfig.type,
          name: fieldConfig.name
        });
        const newFieldId = typeof addFieldResult === 'string'
          ? addFieldResult
          : addFieldResult?.fieldId || addFieldResult?.id || addFieldResult?.field_id;

        const finalFieldId = newFieldId || (() => {
          const existingMeta = resolveFieldMetaByConfig(fieldMetaMap, fieldConfig)?.fieldMeta;
          return existingMeta?.id;
        })();

        if (!finalFieldId) {
          const latestFieldList = await table.getFieldList();
          for (const field of latestFieldList) {
            const name = await field.getName();
            if (name === fieldConfig.name) {
              fieldMetaMap.set(fieldConfig.name, { id: field.id, type: fieldConfig.type });
              console.log(`字段 ${fieldConfig.name} 添加成功，ID: ${field.id}`);
              break;
            }
          }
        } else {
          fieldMetaMap.set(fieldConfig.name, { id: finalFieldId, type: fieldConfig.type });
          console.log(`字段 ${fieldConfig.name} 添加成功，ID: ${finalFieldId}`);
        }

        await ensureFieldDisplayConfig(fieldMetaMap.get(fieldConfig.name)?.id, fieldConfig);
        createdFieldCount++;
      } catch (e) {
        console.error(`添加字段 ${fieldConfig.name} 失败:`, e);
        if (loading.value) throw e;
        ElMessage({ plain: true, message: `添加字段 "${fieldConfig.name}" 失败`, type: 'error', duration: 5000 });
        return null;
      }
  }

  // 构建字段名到ID的映射
  const fieldNameToId = {};
  for (const config of activeFieldConfigs) {
    const matchedField = resolveFieldMetaByConfig(fieldMetaMap, config);
    if (matchedField?.fieldMeta?.id) {
      fieldNameToId[config.name] = matchedField.fieldMeta.id;
    }
  }
  console.log('字段名到ID的映射:', fieldNameToId);

  if (missingFields.length > 0) {
    if (loading.value) showToast(`已自动添加 ${missingFields.length} 个字段`);
    else ElMessage({ plain: true, message: `已自动添加 ${missingFields.length} 个字段`, type: 'success', duration: 3000 });
  }

  return fieldNameToId;
  } catch (error) {
    if (loading.value) throw error;
    console.error('验证/添加字段时出错:', error);
    ElMessage({ plain: true, message: `字段操作失败: ${error.message || error}`, type: 'error', duration: 5000});
    return null;
  }
};

const setupNewTableFields = async (tableId, activeFieldConfigs, onProgress = null) => {
  onProgress?.('正在准备新表字段...');
  const table = await bitable.base.getTableById(tableId);
  const fieldMetaList = await table.getFieldMetaList();
  const defaultFirstField = fieldMetaList[0];

  if (activeFieldConfigs.length === 0) {
    throw new Error('请至少选择一个需要更新的字段');
  }

  if (defaultFirstField && defaultFirstField.name === '文本') {
    onProgress?.(`正在创建字段 1/${activeFieldConfigs.length}：${activeFieldConfigs[0].name}...`);
    await table.setField(defaultFirstField.id, {
      type: activeFieldConfigs[0].type,
      name: activeFieldConfigs[0].name
    });
  }

  for (let index = 1; index < activeFieldConfigs.length; index++) {
    const config = activeFieldConfigs[index];
    onProgress?.(`正在创建字段 ${index + 1}/${activeFieldConfigs.length}：${config.name}...`);
    await table.addField({ type: config.type, name: config.name });
  }

  onProgress?.('正在设置字段格式...');
  const latestFieldList = await table.getFieldList();
  for (const sourceField of latestFieldList) {
    const name = await sourceField.getName();
    const config = activeFieldConfigs.find(item => item.name === name);
    if (!config || (!config.formatter && !config.dateFormat)) {
      continue;
    }
    const { field, fieldType } = await resolveWritableField(table, sourceField);
    if (config.formatter && fieldType === FieldType.Number) {
      await field.setFormatter(config.formatter);
    }
    if (config.dateFormat && fieldType === FieldType.DateTime) {
      await field.setDateFormat(config.dateFormat);
    }
  }
};

const writeDataToRecord = async (table, recordId, item, fieldNameToId, activeFieldConfigs, sourceLinkFieldId) => {
  try {
    console.log(`开始写入记录 ${recordId}`);
    const fields = {};

    for (const config of activeFieldConfigs) {
      const fieldId = fieldNameToId[config.name];
      if (!fieldId) {
        throw new Error(`未找到输出字段「${config.name}」`);
      }
      if (config.key === 'product_url' && fieldId === sourceLinkFieldId) continue;

      try {
        const { field, fieldType } = await resolveWritableField(table, await table.getFieldById(fieldId));
        if (!isFieldTypeCompatible(fieldType, config)) {
          throw new Error(`字段类型不匹配:字段"${config.name}"，仅支持${getExpectedFieldTypeName(config)}`);
        }
        if (config.type === FieldType.Attachment) {
          if (getAttachmentUrls(config, item).length === 0) {
            const cell = await field.createCell([]);
            fields[fieldId] = await cell.getValue();
            continue;
          }
          const files = await createAttachmentFiles(config, item);
          if (files.length > 0) {
            const cell = await field.createCell(files.length === 1 ? files[0] : files);
            fields[fieldId] = await cell.getValue();
          }
          continue;
        }

        const rawValue = config.getValue(item);
        if (config.preserveOnEmpty && (rawValue == null || rawValue === '')) continue;
        const value = normalizeFieldValue(rawValue, config, fieldType);
        console.log(`写入字段 ${config.name} (${fieldId}):`, value);
        const cell = await field.createCell(value);
        fields[fieldId] = await cell.getValue();
      } catch (e) {
        console.error(`准备字段 ${config.name} 失败:`, e);
        throw e;
      }
    }

    if (!Object.keys(fields).length) {
      if (typeof props !== 'undefined' && props.productDetail && activeFieldConfigs.length) return 0;
      throw new Error('没有可写入的字段');
    }
    try { await table.setRecord(recordId, { fields }); }
    catch (error) { error.writeUncertain = true; throw error; }
    console.log(`记录 ${recordId} 已一次写入 ${Object.keys(fields).length} 个字段`);
    return 1;
  } catch (error) {
    console.error('写入记录失败:', error);
    throw error;
  }
};

const writeErrorMessageToFirstField = async (table, recordId, message, fieldNameToId, activeFieldConfigs) => {
  const firstFieldName = activeFieldConfigs[0]?.name || FIELD_CONFIG[0]?.name;
  const fieldId = firstFieldName ? fieldNameToId[firstFieldName] : "";

  if (!fieldId) {
    console.warn("未找到第一个字段，无法写入错误信息");
    return;
  }

  try {
    const field = await table.getFieldById(fieldId);
    await field.setValue(recordId, message);
    console.log(`已将错误信息写入字段 ${firstFieldName}:`, message);
  } catch (error) {
    console.error("写入错误信息失败:", error);
  }
};

const createCellValue = async (table, fieldId, item, config, rawValue = config.type === FieldType.Attachment ? undefined : config.getValue(item)) => {
  const { field, fieldType } = await resolveWritableField(table, await table.getFieldById(fieldId));
  if (!isFieldTypeCompatible(fieldType, config)) {
    throw new Error(`字段类型不匹配:字段"${config.name}"，仅支持${getExpectedFieldTypeName(config)}`);
  }
  if (config.type === FieldType.Attachment) {
    if (getAttachmentUrls(config, item).length === 0) {
      return await field.createCell([]);
    }
    try {
      const files = await createAttachmentFiles(config, item);
      if (files.length === 0) {
        return null;
      }
      return await field.createCell(files.length === 1 ? files[0] : files);
    } catch (error) {
      console.log('附件下载失败，跳过附件写入:', error);
      return null;
    }
  }

  const value = normalizeFieldValue(rawValue, config, fieldType);
  return await field.createCell(value);
};

const appendRecordsToTable = async (tableId, list, activeFieldConfigs, options = {}) => {
  const table = await bitable.base.getTableById(tableId);
  const fieldList = await table.getFieldList();
  const fieldMetaMap = new Map();

  for (const field of fieldList) {
    const name = await field.getName();
    fieldMetaMap.set(name, field.id);
  }

  const records = [];
  const normalizedRecords = [];
  for (const item of list) {
    const cells = [];
    const fields = {};
    for (const config of activeFieldConfigs) {
      const mapping = options.fieldMappings?.find(item => item.source_key === config.key && item.target_field_id);
      const fieldId = mapping?.target_field_id || fieldMetaMap.get(config.name);
      if (!fieldId) {
        continue;
      }
      try {
        const rawValue = config.type === FieldType.Attachment ? undefined : config.getValue(item);
        const cell = await createCellValue(table, fieldId, item, config, rawValue);
        if (cell !== null && cell !== undefined) {
          cells.push(cell);
          if (!config.preserveOnEmpty || (rawValue != null && rawValue !== '')) {
            fields[fieldId] = await cell.getValue();
          }
        }
      } catch (error) {
        console.error(`创建字段 ${config.name} 单元格失败:`, error);
        throw error;
      }
    }
    if (cells.length > 0) {
      records.push(cells);
      normalizedRecords.push(fields);
    }
  }

  if (records.length === 0) return 0;
  if (options.writeMode !== 'upsert') {
    try { await table.addRecords(records); } catch (error) { error.writeUncertain = true; throw error; }
    return records.length;
  }

  const getFieldId = (key) => options.fieldMappings?.find(item => item.source_key === key && item.target_field_id)?.target_field_id
    || fieldMetaMap.get(FIELD_CONFIG.find(field => field.key === key)?.name);
  const productDetail = typeof props !== 'undefined' && props.productDetail;
  const idFieldId = getFieldId(productDetail ? 'product_id' : 'social_id');
  const platformFieldId = productDetail ? null : getFieldId('social_type');
  if (!idFieldId || (!productDetail && !platformFieldId)) {
    throw new Error(productDetail ? '更新或新增需要“商品ID”字段' : '更新或新增需要“平台”和“作品ID”字段');
  }
  const productKey = value => Array.isArray(value) ? value.map(productKey).join('') : String(value?.text ?? value ?? '').trim();
  const normalizeKeyPart = value => Array.isArray(value) ? value.map(normalizeKeyPart).join(',') : String(value?.text ?? value?.name ?? value ?? '').trim().toLowerCase();
  const keyOf = (id, platform) => {
    if (productDetail) return productKey(id);
    const type = normalizeKeyPart(platform);
    const videoId = normalizeKeyPart(id);
    return type && videoId ? `${type}::${videoId}` : '';
  };

  const cacheKey = JSON.stringify([tableId, idFieldId, platformFieldId]);
  let existingByKey = options.upsertIndex?.get(cacheKey);
  if (!existingByKey) {
    existingByKey = new Map();
    let pageToken;
    do {
      const result = await table.getRecordsByPage({ pageSize: 200, pageToken });
      for (const record of result.records || []) {
        const key = keyOf(record.fields?.[idFieldId], record.fields?.[platformFieldId]);
        if (key) existingByKey.set(key, record.recordId);
      }
      pageToken = result.hasMore ? result.pageToken : undefined;
    } while (pageToken !== undefined);
    options.upsertIndex?.set(cacheKey, existingByKey);
  }

  const updates = [];
  const creates = [];
  list.forEach((item, index) => {
    const key = keyOf(productDetail ? item.product_id : item.social_id, item.social_type);
    const recordId = existingByKey.get(key);
    if (recordId) updates.push({ recordId, fields: normalizedRecords[index] });
    else creates.push({ key, cells: records[index] });
  });
  try {
    if (updates.length) await table.setRecords(updates);
    if (creates.length) {
      const ids = await table.addRecords(creates.map(item => item.cells));
      if (Array.isArray(ids) && ids.length === creates.length && ids.every(Boolean)) {
        creates.forEach(({ key }, index) => { if (key) existingByKey.set(key, ids[index]); });
      } else options.upsertIndex?.delete(cacheKey);
    }
  } catch (error) {
    options.upsertIndex?.delete(cacheKey);
    error.writeUncertain = true;
    throw error;
  }
  return records.length;
};

const fetchVideoDataByRows = async (rowList, {
  sourceTable = null,
  writeFailureToCurrent = false,
  fieldNameToId = null,
  activeFieldConfigs = [],
  selectedFieldKeys = activeFieldConfigs.map(field => field.key),
  onSuccess = null,
} = {}) => {
  executionResult.setTotal(rowList.length);
  let successCount = 0;
  let failCount = 0;

  showToast(`准备处理 ${rowList.length} 条数据...`, true);

  for (let index = 0; index < rowList.length; index++) {
    if (stopRequested.value) {
      break;
    }

    const { url, recordId, rawValue } = rowList[index];
    let dataFetched = false;

    try {
      showToast(`正在处理 ${Math.min(index + 1, rowList.length)}/${rowList.length} 条...`, true);
      console.log(`正在处理第 ${index + 1}/${rowList.length} 条:`, { url, rawValue });

      const productRequest = props.productDetail ? buildProductDetailRequest(url) : null;
      const response = await feishuRequest({
        url: buildFeishuApiPath(props.productDetail ? '/v1/feishu/product/detail' : '/v1/feishu/social_info'),
        method: 'post',
        skipPluginVersion: props.productDetail,
        headers: { 'authorization': `Bearer ${props.api_key}` },
        data: {
          ...(productRequest || { url, raw_value: rawValue, source: 'feishu_bitable_video_fetch' }),
          selected_field_keys: selectedFieldKeys,
        }
      });

      const res = response.data;
      console.log(`接口返回数据:`, res);

      if (res.sta === 0 && res.data) {
        if (props.productDetail && (!String(res.data.product_id || '').trim() || !String(res.data.title || '').trim())) {
          throw new Error('商品详情缺少商品ID或商品标题');
        }
        dataFetched = true;
        const item = { ...res.data, __recordId: recordId };
        if (productRequest) {
          const isXhs = productRequest.social_type === 'xhs';
          item.product_url = productRequest.url;
          item.social_type = isXhs ? '小红书' : '抖音';
          item.sku_id = isXhs ? item.product_id : '';
        }
        if (onSuccess) {
          executionResult.written(await onSuccess(item, index));
        }
        console.log(`第 ${index + 1} 条处理并写入成功`);
        successCount++;
        executionResult.success();
        continue;
      }

      const errorMessage = res?.msg || res?.message || (props.productDetail ? '获取商品详情失败' : '获取音视频数据失败');
      console.error(`接口返回错误:`, errorMessage);
      if (!props.productDetail && writeFailureToCurrent && recordId && fieldNameToId) {
        await writeErrorMessageToFirstField(sourceTable, recordId, errorMessage, fieldNameToId, activeFieldConfigs);
      }
      executionResult.failure(url, errorMessage);
      taskFeedback.recordFailure(errorMessage, { index: index + 1 });
      failCount++;
    } catch (error) {
      const errorMessage = error?.response?.data?.msg || error?.message || '请求失败';
      console.error(`处理第 ${index + 1} 条失败:`, errorMessage);
      executionResult.failure(url, error, { writeUncertain: !!error?.writeUncertain });
      if (error?.code === 'INVALID_API_KEY') {
        throw error;
      }
      if (dataFetched) {
        taskFeedback.recordFailure(`数据写入失败：${errorMessage}`, { index: index + 1 });
      } else if (!props.productDetail && writeFailureToCurrent && recordId && fieldNameToId) {
        await writeErrorMessageToFirstField(sourceTable, recordId, errorMessage, fieldNameToId, activeFieldConfigs);
      }
      if (!dataFetched) taskFeedback.recordFailure(errorMessage, { index: index + 1 });
      failCount++;
    }
  }

  return { successCount, failCount, stopped: stopRequested.value };
};

const requestStop = () => {
  if (!loading.value) {
    return;
  }

  stopRequested.value = true;
  showToast('正在停止，等待当前请求完成...', true);
};

const extractUrlHint = (value) => {
  if (!value) return null;

  if (typeof value === 'string') {
    const text = value.trim();
    return parseManualUrls(text)[0] || text || null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = item?.type === 'url' ? item.link : item?.text;
      if (typeof candidate === 'string' && candidate.trim()) {
        return parseManualUrls(candidate)[0] || candidate.trim();
      }
    }
  }

  return null;
};

const getCellValuesByFieldId = (table, recordIds, fieldId) =>
  readSourceRows(table, recordIds, fieldId, (recordId, rawValue) => {
    const url = extractUrlHint(rawValue);
    const hasRawValue = rawValue != null && (!Array.isArray(rawValue) || rawValue.length > 0);
    return url || hasRawValue ? { recordId, url, rawValue } : null;
  });

const validateBaseForm = (config) => {
  if (!props.api_key) {
    ElMessage({ plain: true, message: '请先设置 API Key', type: 'warning', duration: 3000 });
    return false;
  }

  if (config.mode === 'table') {
    if (!config.videoLinkFieldId) {
      ElMessage({ plain: true, message: `请选择${props.productDetail ? '商品' : '作品'}链接所在字段`, type: 'warning', duration: 3000 });
      return false;
    }

    if (config.videoLinkFieldId === 'nodata') {
      ElMessage({ plain: true, message: '未在数据表页面，无法读取字段信息。请先打开目标数据表，再重试操作。', type: 'error', duration: 3000 });
      return false;
    }
  } else {
    if (!config.manualUrls || !config.manualUrls.trim()) {
      ElMessage({ plain: true, message: `请输入${props.productDetail ? '商品' : '作品'}链接`, type: 'warning', duration: 3000 });
      return false;
    }

    const urls = parseManualUrls(config.manualUrls);
    if (urls.length === 0) {
      ElMessage({ plain: true, message: `请至少输入一个有效的${props.productDetail ? '商品' : '作品'}链接`, type: 'warning', duration: 3000 });
      return false;
    }
  }

  if (config.targetType === 'existing' && !config.targetTableId) {
    ElMessage({ plain: true, message: '请选择现有表格', type: 'warning', duration: 3000 });
    return false;
  }

  if (getActiveFieldConfigs(config.selectedFieldKeys || selectedFieldKeys.value).length === 0) {
    ElMessage({ plain: true, message: '请至少选择一个需要更新的字段', type: 'warning', duration: 3000 });
    return false;
  }

  return true;
};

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

const getCurrentSourceContext = async (videoLinkFieldId, config = {}) => {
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
  const videoLinkFieldName = await getFieldNameById(activeTable.id, videoLinkFieldId);

  return {
    baseId: selection.baseId || '',
    sourceTableId: activeTable.id || selection.tableId || '',
    sourceTableName,
    sourceViewId: activeView.id || selection.viewId || '',
    sourceViewName,
    videoLinkFieldName,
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
    ElMessage({ plain: true, message: '定时任务不支持“执行选中行”，请改为“执行所有行”或“执行前N行”', type: 'warning', duration: 3000 });
    return null;
  }

  const activeFieldConfigs = getWriteFieldConfigs(
    config.selectedFieldKeys,
    config.mode === 'manual' ? config.writeMode : 'upsert'
  );
  let sourceContext = {
    baseId: '',
    sourceTableId: '',
    sourceTableName: '',
    sourceViewId: '',
    sourceViewName: '',
    videoLinkFieldName: '',
  };
  let resolvedTargetTableId = '';
  let resolvedTargetTableName = '';

  if (config.mode === 'table') {
    sourceContext = await getCurrentSourceContext(config.videoLinkFieldId, config);
    resolvedTargetTableId = config.targetType === 'current'
      ? sourceContext.sourceTableId
      : config.targetTableId;
    resolvedTargetTableName = config.targetType === 'current'
      ? sourceContext.sourceTableName
      : await getTableNameById(config.targetTableId);
  } else if (config.targetType === 'existing') {
    const selection = await bitable.base.getSelection();
    sourceContext.baseId = selection.baseId || '';
    resolvedTargetTableId = config.targetTableId;
    resolvedTargetTableName = await getTableNameById(config.targetTableId);
  } else {
    const selection = await bitable.base.getSelection();
    sourceContext.baseId = selection.baseId || '';
    resolvedTargetTableId = '';
    resolvedTargetTableName = MANUAL_TABLE_BASE_NAME;
  }

  const snapshot = {
    plugin_type: TASK_PLUGIN_TYPE,
    base_id: sourceContext.baseId,
    mode: config.mode,
    target_type: config.targetType,
    target_table_id: config.targetTableId || '',
    target_table_name: config.targetType === 'existing' ? resolvedTargetTableName : '',
    resolved_target_table_id: resolvedTargetTableId,
    resolved_target_table_name: resolvedTargetTableName,
    source_table_id: sourceContext.sourceTableId,
    source_table_name: sourceContext.sourceTableName,
    source_view_id: sourceContext.sourceViewId,
    source_view_name: sourceContext.sourceViewName,
    video_link_field_id: config.videoLinkFieldId || '',
    video_link_field_name: sourceContext.videoLinkFieldName,
    ...(config.mode === 'table' && inputFilter ? { input_filter: inputFilter } : {}),
    scope: config.scope,
    row_count: Number(config.rowCount) || 5,
    manual_urls: config.manualUrls || '',
    selected_field_keys: activeFieldConfigs.map(item => item.key),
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

const buildTaskSummary = (task) => {
  const snapshot = task.snapshot || {};
  const modeLabel = snapshot.mode === 'manual' ? '手动输入' : '从表格选取';
  const scopeLabel = snapshot.mode === 'manual'
    ? `${parseManualUrls(snapshot.manual_urls || '').length || 0} 个链接`
    : snapshot.scope === 'all'
      ? '所有行'
      : snapshot.scope === 'selected'
        ? '选中行'
        : `前 ${snapshot.row_count || 0} 行`;
  const fieldCount = Array.isArray(snapshot.selected_field_keys) ? snapshot.selected_field_keys.length : 0;
  return `${modeLabel} · ${scopeLabel} · 输出字段 ${fieldCount} 个`;
};

const getTaskDisplayName = (task) => {
  return task.name
    || task.snapshot?.resolved_target_table_name
    || task.snapshot?.target_table_name
    || task.snapshot?.source_table_name
    || '未命名任务';
};

const getTaskDisplayTitle = (task, maxLength = 18) => {
  const name = getTaskDisplayName(task);
  if (!name || name.length <= maxLength) {
    return name;
  }
  return `${name.slice(0, maxLength)}...`;
};

const toggleTaskManager = () => {
  taskManagerExpanded.value = !taskManagerExpanded.value;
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
    videoLinkFieldId: formData.value.videoLinkFieldId,
    inputFilter: cloneInputFilter(formData.value.inputFilter),
    scope: formData.value.scope,
    rowCount: formData.value.rowCount,
    manualUrls: formData.value.manualUrls,
    targetTableId: formData.value.targetTableId,
    writeMode: formData.value.writeMode,
    fieldMappings: cloneFieldMappings(mappingDraft.value),
    selectedFieldKeys: [...selectedFieldKeys.value],
  };
  taskTableFieldOptions.value = tableFieldOptions.value.map(field => ({ ...field }));
  taskOutputTableId.value = tableConfigApplying.value ? '' : mainOutputTableId.value;

  if (formData.value.mode === 'table' && formData.value.videoLinkFieldId) {
    try {
      const activeTable = await bitable.base.getActiveTable();
      taskDialogForm.value.sourceTableId = activeTable.id;
      taskDialogForm.value.sourceTableName = await activeTable.getName();
      ensureOption(fieldOptions, {
        id: formData.value.videoLinkFieldId,
        name: await getFieldNameById(activeTable.id, formData.value.videoLinkFieldId),
      });
    } catch (error) {
      console.error('同步当前表格配置失败:', error);
    }
  }

  if (formData.value.targetType === 'existing' && formData.value.targetTableId) {
    ensureOption(tableOptions, {
      id: formData.value.targetTableId,
      name: await getTableNameById(formData.value.targetTableId),
    });
  }
};

const prepareInlineScheduleForm = async () => {
  if (formData.value.mode === 'table') {
    await getFieldListByType({ silent: true });
  }

  if (tableOptions.value.length === 0) {
    await loadTableOptions();
  }

  if (!taskDialogForm.value.name && !taskDialogForm.value.personalBaseToken) {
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
  const shouldLoadTables = tableOptions.value.length === 0;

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
    targetType: snapshot.target_type || 'current',
    videoLinkFieldId: snapshot.video_link_field_id || '',
    inputFilter: cloneInputFilter(snapshot.input_filter),
    scope: snapshot.scope || 'n',
    rowCount: snapshot.row_count || 5,
    manualUrls: snapshot.manual_urls || '',
    targetTableId: snapshot.target_table_id || '',
    writeMode: snapshot.write_mode || 'upsert',
    fieldMappings: cloneFieldMappings(snapshot.field_mappings || []),
    selectedFieldKeys: Array.isArray(snapshot.selected_field_keys) && snapshot.selected_field_keys.length > 0
      ? snapshot.selected_field_keys
      : getDefaultSelectedFieldKeys(),
    sourceTableId: snapshot.source_table_id || '',
    sourceTableName: snapshot.source_table_name || '',
    sourceViewId: snapshot.source_view_id || '',
    sourceViewName: snapshot.source_view_name || '',
    resolvedTargetTableId: snapshot.resolved_target_table_id || '',
    resolvedTargetTableName: snapshot.resolved_target_table_name || '',
    videoLinkFieldName: snapshot.video_link_field_name || '',
    baseId: task.base_id || snapshot.base_id || '',
  };

  ensureOption(fieldOptions, {
    id: snapshot.video_link_field_id || '',
    name: snapshot.video_link_field_name || '原字段',
  });
  ensureOption(tableOptions, {
    id: snapshot.target_table_id || '',
    name: snapshot.target_table_name || snapshot.resolved_target_table_name || '原目标表',
  });

  const dialogForm = taskDialogForm.value;
  taskDialogVisible.value = true;
  if (shouldLoadTables) void loadTableOptions();

  const configTableId = taskDialogForm.value.targetType === 'existing'
    ? taskDialogForm.value.targetTableId
    : taskDialogForm.value.targetType === 'current'
      ? taskDialogForm.value.sourceTableId || taskDialogForm.value.resolvedTargetTableId
      : '';
  await loadTaskTableOutputConfig(configTableId);

  if (!taskDialogVisible.value || taskDialogForm.value !== dialogForm) return;
  if (dialogForm.mode === 'table') {
    await getFieldListByType({ silent: true });
  }
};

const saveTask = async () => {
  if (taskDialogLoading.value) return;
  const taskId = editingTaskId.value;
  const form = taskDialogForm.value;
  const inDialog = taskDialogVisible.value;
  taskDialogLoading.value = true;

  try {
    const config = JSON.parse(JSON.stringify(form));
    const targetFieldOptions = JSON.parse(JSON.stringify(inDialog ? taskTableFieldOptions.value : tableFieldOptions.value));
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
    const isConfiguredTarget = config.targetType === 'current'
      || (config.targetType === 'existing' && config.targetTableId);
    if (isConfiguredTarget) {
      const hasIncompleteMapping = config.fieldMappings.some(item => !item.source_key || !item.target_field_id);
      if (hasIncompleteMapping) {
        ElMessage({ plain: true, message: '请完成字段映射后再保存任务', type: 'warning', duration: 3000 });
        return;
      }
      await saveTableOutputConfig({
        targetType: config.targetType,
        targetTableId: config.targetTableId,
        resolvedTargetTableId: config.sourceTableId && taskId
          ? config.sourceTableId : '',
        writeMode: config.writeMode,
        fieldMappings: config.fieldMappings,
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
      type: 'success',
      duration: 3000,
    });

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
    ElMessage({ plain: true, message: '定时任务已删除', type: 'success' , duration: 3000 });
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
      data: {
        enabled: nextEnabled,
      },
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
        schedule: {
          enabled: nextEnabled,
        },
      });
    }

    ElMessage({ plain: true, message: '任务状态已更新', type: 'success' , duration: 3000 });
  } catch (error) {
    console.error('更新任务状态失败:', error);
    ElMessage({ plain: true, message: error.message || '更新任务状态失败', type: 'error', duration: 5000 });
  } finally {
    pendingTaskRequests.delete(excludedTaskIds);
  }
};

const handleTableModeSubmit = async () => {
  if (loading.value) return;
  console.log('=== 提交调试信息 ===');
  console.log('当前选中的数据范围:', formData.value.scope);
  console.log('选中的字段ID:', formData.value.videoLinkFieldId);
  console.log('行数:', formData.value.rowCount);

  const executionSelectedFieldKeys = [...selectedFieldKeys.value];
  if (!validateBaseForm({
    ...formData.value,
    selectedFieldKeys: executionSelectedFieldKeys,
  })) {
    return;
  }

  let executionMappings = cloneFieldMappings(mappingDraft.value);
  let executionWriteMode = formData.value.writeMode;
  const sourceLinkFieldId = formData.value.videoLinkFieldId;
  stopRequested.value = false;
  loading.value = true;
  showToast('正在启动作品详情获取...', true, { begin: true });
  await nextTick();

  try {
    showToast('正在读取来源表数据...');
    const sourceTable = await bitable.base.getActiveTable();
    if (await ensureMainTableOutputConfig(sourceTable)) {
      executionMappings = cloneFieldMappings(mappingDraft.value);
      executionWriteMode = formData.value.writeMode;
    }
    const inputFilter = await validateConfiguredInputFilter(formData.value, sourceTable);
    const activeFieldConfigs = getActiveFieldConfigs(executionSelectedFieldKeys);
    showToast('正在读取待处理记录...');
    let recordIdList = await getRecordIdListByScope(
      sourceTable,
      formData.value.scope,
      formData.value.rowCount
    );

    console.log('获取到的记录ID列表:', recordIdList);

    if (!recordIdList) {
      finishToast('任务未开始', { type: 'info' });
      return;
    }

    if (inputFilter) {
      showToast('正在筛选符合条件的记录...');
      recordIdList = await filterRecordIds(sourceTable, recordIdList, inputFilter);
      if (stopRequested.value) {
        finishToast('任务已停止', { stopped: true, successCount: 0, failCount: 0 });
        return;
      }
      if (!recordIdList.length) {
        finishToast('没有符合筛选条件的数据', { empty: true });
        return;
      }
    }

    showToast('正在读取作品链接...');
    const rowList = await getCellValuesByFieldId(sourceTable, recordIdList, sourceLinkFieldId);
    if (stopRequested.value) {
      finishToast('任务已停止', { stopped: true, successCount: 0, failCount: 0 });
      return;
    }
    if (inputFilter && !rowList.length) {
      finishToast('符合条件的行中没有可用链接', { empty: true });
      return;
    }

    console.log('提取的视频链接:', rowList, '对应的recordIdList:', recordIdList);
    if (formData.value.targetType === 'current') {
      const fieldNameToId = await validateAndAddFields(
        sourceTable.id,
        activeFieldConfigs,
        executionMappings,
        showExecutionProgress
      );
      if (!fieldNameToId) {
        if (taskFeedback.toastLoading.value) finishToast('目标字段校验未通过，任务未开始', { type: 'info' });
        return;
      }

      const { successCount, failCount, stopped } = await fetchVideoDataByRows(rowList, {
        sourceTable,
        writeFailureToCurrent: true,
        fieldNameToId,
        activeFieldConfigs,
        selectedFieldKeys: executionSelectedFieldKeys,
        onSuccess: (item) => writeDataToRecord(sourceTable, item.__recordId, item, fieldNameToId, activeFieldConfigs, sourceLinkFieldId),
      });

      finishToast(
        stopped
          ? `任务已停止：成功 ${successCount} 条，失败 ${failCount} 条`
          : `处理完成：成功 ${successCount} 条，失败 ${failCount} 条`,
        { stopped, successCount, failCount, empty: successCount === 0 && failCount === 0 }
      );
      return;
    }

    const targetTableId = await resolveTargetTableId(
      formData.value.targetType,
      activeFieldConfigs,
      executionMappings,
      showExecutionProgress
    );
    if (!targetTableId) {
      if (taskFeedback.toastLoading.value) finishToast('目标表字段校验未通过，任务未开始', { type: 'info' });
      return;
    }

    const upsertIndex = new Map();
    const { successCount, failCount, stopped } = await fetchVideoDataByRows(rowList, {
      activeFieldConfigs,
      selectedFieldKeys: executionSelectedFieldKeys,
      onSuccess: (item) => appendRecordsToTable(targetTableId, [item], activeFieldConfigs, { upsertIndex, fieldMappings: executionMappings, writeMode: executionWriteMode }),
    });

    finishToast(
      stopped
        ? `任务已停止：成功 ${successCount} 条，失败 ${failCount} 条`
        : `处理完成：成功 ${successCount} 条，失败 ${failCount} 条`,
      { stopped, successCount, failCount, empty: successCount === 0 && failCount === 0 }
    );

  } catch (error) {
    console.error('获取数据失败:', error);
    const errorMessage = error?.response?.data?.msg || error?.message || (props.productDetail ? '获取商品详情失败' : '获取音视频数据失败');
    executionResult.fail(error, { paused: !!(error?.writeUncertain || error?.requiresReopen || error?.stopPolling) });
    taskFeedback.fail(Object.assign(new Error(`处理失败：${errorMessage}`), { requiresReopen: error?.requiresReopen, stopPolling: error?.stopPolling }), { persist: /核对|重新(?:打开|进入)|暂停写入/.test(errorMessage) });
  } finally {
    loading.value = false;
    stopRequested.value = false;
  }
};

const handleManualModeSubmit = async () => {
  if (loading.value) return;
  const executionSelectedFieldKeys = [...selectedFieldKeys.value];
  if (!validateBaseForm({
    ...formData.value,
    selectedFieldKeys: executionSelectedFieldKeys,
  })) {
    return;
  }

  let executionMappings = cloneFieldMappings(mappingDraft.value);
  let executionWriteMode = formData.value.writeMode;
  stopRequested.value = false;
  loading.value = true;
  showToast('正在启动作品详情获取...', true, { begin: true });
  await nextTick();

  try {
    if (await ensureMainTableOutputConfig()) {
      executionMappings = cloneFieldMappings(mappingDraft.value);
      executionWriteMode = formData.value.writeMode;
    }
    showToast('正在整理作品链接...');
    const urls = parseManualUrls(formData.value.manualUrls);
    const activeFieldConfigs = getWriteFieldConfigs(executionSelectedFieldKeys);
    const rowList = urls.map(url => ({ url, rawValue: url }));
    const targetTableId = await resolveTargetTableId(
      formData.value.targetType,
      activeFieldConfigs,
      executionMappings,
      showExecutionProgress
    );
    if (!targetTableId) {
      if (taskFeedback.toastLoading.value) finishToast('目标表字段校验未通过，任务未开始', { type: 'info' });
      return;
    }

    const upsertIndex = new Map();
    const { successCount, failCount, stopped } = await fetchVideoDataByRows(rowList, {
      activeFieldConfigs,
      selectedFieldKeys: executionSelectedFieldKeys,
      onSuccess: (item) => appendRecordsToTable(targetTableId, [item], activeFieldConfigs, { upsertIndex, fieldMappings: executionMappings, writeMode: executionWriteMode }),
    });

    finishToast(
      stopped
        ? `任务已停止：成功 ${successCount} 条，失败 ${failCount} 条`
        : `处理完成：成功 ${successCount} 条，失败 ${failCount} 条`,
      { stopped, successCount, failCount, empty: successCount === 0 && failCount === 0 }
    );
  } catch (error) {
    console.error('获取数据失败:', error);
    const errorMessage = error?.response?.data?.msg || error?.message || (props.productDetail ? '获取商品详情失败' : '获取音视频数据失败');
    executionResult.fail(error, { paused: !!(error?.writeUncertain || error?.requiresReopen || error?.stopPolling) });
    taskFeedback.fail(Object.assign(new Error(`处理失败：${errorMessage}`), { requiresReopen: error?.requiresReopen, stopPolling: error?.stopPolling }), { persist: /核对|重新(?:打开|进入)|暂停写入/.test(errorMessage) });
  } finally {
    loading.value = false;
    stopRequested.value = false;
  }
};

const handleSubmit = async () => {
  if (loading.value) return;
  stopRequested.value = false;
  if (formData.value.mode === 'manual') {
    await handleManualModeSubmit();
    return;
  }

  await handleTableModeSubmit();
};

const handleTaskAction = () => {
  if (stopRequested.value || noticeRequiresReopen.value) return;
  if (loading.value) {
    requestStop();
    return;
  }
  return handleSubmit();
};

const stepNumber = (delta) => {
  let val = formData.value.rowCount || 5;
  val = Math.max(1, Math.min(100, val + delta));
  formData.value.rowCount = val;
};

const clampNumber = () => {
  let val = formData.value.rowCount || 5;
  val = Math.max(1, Math.min(100, val));
  formData.value.rowCount = val;
};

const stepTaskNumber = (delta) => {
  let val = taskDialogForm.value.rowCount || 5;
  val = Math.max(1, Math.min(100, val + delta));
  taskDialogForm.value.rowCount = val;
};

const showToast = (text, isLoading = true, options = {}) => {
  if (props.productDetail) text = text.replace(/作品|音视频/g, '商品');
  if (isLoading) {
    const progressOptions = { stopping: stopRequested.value, ...options };
    if (options.begin) { executionResult.begin(); taskFeedback.begin(text, progressOptions); }
    else taskFeedback.progress(text, progressOptions);
  } else {
    taskFeedback.finish(text, options);
  }
};

const showExecutionProgress = (message) => {
  showToast(stopRequested.value
    ? '正在停止，等待当前操作完成...'
    : message);
};

const finishToast = (text, options = {}) => {
  if (options.successCount != null || options.empty) executionResult.finish({ stopped: options.stopped, reason: options.successCount == null ? text : '' });
  showToast(text, false, options);
};

const hideToast = () => { taskFeedback.hide(); };

onMounted(() => {
  const initialMainConfigReadId = mainConfigReadId.value;
  unsubscribeSelectionChange = bitable.base.onSelectionChange(handleSourceSelectionChange);
  if (formData.value.mode === 'table') {
    getFieldListByType({ silent: true });
  }

  Promise.all([
    loadSelectedFieldKeys(),
    props.productDetail ? Promise.resolve() : loadTaskList(),
    loadTableOutputConfigs(),
  ]).then(([, , configsLoaded]) => {
    if (configsLoaded && initialMainConfigReadId === mainConfigReadId.value
      && formData.value.mode === 'table' && formData.value.targetType === 'current') {
      return loadCurrentTableOutputConfig();
    }
  }).finally(() => {
    fieldSelectionReady.value = true;
  });
});

onUnmounted(() => {
  ++tableConfigsReadId.value;
  ++mainConfigReadId.value;
  unsubscribeSelectionChange?.();
  fieldReadRequests.delete(fieldOptions);
});

watch([loading, taskDialogLoading, taskDialogVisible], () => {
  if (linkFieldContext.pendingSelection) {
    handleSourceSelectionChange({ data: linkFieldContext.pendingSelection });
  }
});

watch(selectedFieldKeys, (keys) => {
  if (!fieldSelectionReady.value) {
    return;
  }

  saveSelectedFieldKeys(keys);
}, { deep: true });

watch(
  () => formData.value.mode,
  (mode) => {
    if (mode === 'table') {
      getFieldListByType({ silent: false });
      formData.value.targetType = 'current';
      loadCurrentTableOutputConfig();
    } else if (formData.value.targetType === 'current') {
      formData.value.targetType = 'new';
    }

    if (formData.value.targetType === 'existing' && tableOptions.value.length === 0) {
      loadTableOptions();
      return;
    }

    if (mode !== 'manual' && formData.value.targetType !== 'existing') {
      formData.value.targetTableId = '';
    }

    if (formData.value.executionMode === 'schedule') {
      prepareInlineScheduleForm();
    }
  }
);

watch(
  () => formData.value.targetType,
  (targetType) => {
    ++mainConfigReadId.value;
    mainOutputTableId.value = '';
    tableConfigApplying.value = false;
    if (targetType === 'current') loadCurrentTableOutputConfig();
    if (targetType === 'existing' && formData.value.targetTableId) applyTableConfig(formData.value.targetTableId);
    if (targetType === 'existing' && tableOptions.value.length === 0) {
      loadTableOptions();
      return;
    }

    if (targetType !== 'existing' && formData.value.mode !== 'table') {
      formData.value.targetTableId = '';
      formData.value.writeMode = 'upsert';
      mappingDraft.value = [];
      tableFieldOptions.value = [];
    }

    if (formData.value.executionMode === 'schedule') {
      syncMainFormToTaskForm();
    }
  }
);

watch(
  () => [
    formData.value.videoLinkFieldId,
    formData.value.scope,
    formData.value.inputFilter,
    formData.value.rowCount,
    formData.value.manualUrls,
    formData.value.targetTableId,
    formData.value.writeMode,
    formData.value.executionMode,
  ],
  () => {
    if (formData.value.executionMode === 'schedule') {
      syncMainFormToTaskForm();
    }
  }
);

watch(
  [() => formData.value.targetTableId, tableConfigsLoaded],
  async ([tableId, configsLoaded], [previousTableId]) => {
    if (configsLoaded && formData.value.targetType === 'existing' && tableId
      && (tableId !== previousTableId || mainOutputTableId.value !== tableId)) {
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
  (visible) => {
    if (!visible) {
      taskConfigReadId.value++;
      taskOutputTableId.value = '';
      taskOutputLoading.value = false;
      taskOutputError.value = '';
      fieldReadRequests.delete(taskTableFieldOptions);
      taskDialogForm.value = getDefaultTaskDialogForm();
      taskDialogMode.value = 'create';
      editingTaskId.value = null;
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
      <span class="sub-page-back" :aria-disabled="loading" :title="(loading) ? '请等待任务结束后返回' : '返回'" @click="!(loading) && emit('back')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="16" height="16">
          <polyline points="15 18 9 12 15 6"></polyline>
        </svg>
      </span>
      <span class="sub-page-title">{{ detailSubject }}详情获取</span>
    </div>
    <div class="form-card">
      <div class="execution-config" :class="{ 'product-detail-config': productDetail }" :inert="loading ? '' : null" :aria-busy="loading">
      <div class="section-heading"><span class="section-step">1</span><span>获取设置</span></div>
      <div class="choice-group">
        <div class="choice-label">{{ detailSubject }}链接来源</div>
        <el-radio-group v-model="formData.mode" class="choice-radio-group">
          <el-radio value="table">从表格选取</el-radio>
          <el-radio value="manual">手动输入</el-radio>
        </el-radio-group>
      </div>
      <el-form ref="form" class="form" :model="formData" label-position="top">
        <template v-if="formData.mode === 'table'">
        <el-form-item label="">
          <div slot="label" class="c-label">
            {{ detailSubject }}链接所在字段
          </div>
          <el-select
            v-model="formData.videoLinkFieldId"
            :loading="fieldListLoading"
            :disabled="fieldListLoading || loading || taskDialogLoading"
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
          </div>
          <el-radio-group v-model="formData.scope" class="custom-radio-group">
            <el-radio value="all" class="custom-radio-item">所有行</el-radio>
            <el-radio value="selected" class="custom-radio-item">选中行</el-radio>
            <el-radio value="n" class="custom-radio-item">
              <span class="radio-label-text">前</span>
              <div class="custom-stepper-input">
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
                    @click.stop="stepNumber(1)"
                    :disabled="formData.rowCount >= 100"
                    class="stepper-btn stepper-btn-up"
                  ></button>
                  <button
                    type="button"
                    @click.stop="stepNumber(-1)"
                    :disabled="formData.rowCount <= 1"
                    class="stepper-btn stepper-btn-down"
                  ></button>
                </div>
              </div>
              <span class="range-unit">行</span>
            </el-radio>
          </el-radio-group>
        </el-form-item>
          <InputFilterEditor ref="inputFilterEditor" v-model="formData.inputFilter" />
        </template>

        <template v-else>
          <el-form-item>
            <div slot="label" class="c-label">
              {{ detailSubject }}链接
            </div>
            <el-input
              v-model="formData.manualUrls"
              type="textarea"
              :rows="4"
              class="c-input"
              :placeholder="`请输入${detailSubject}链接，支持批量输入（多个链接请换行或用逗号分隔）`"
            />
          </el-form-item>
        </template>

        <div class="output-config">
          <div class="section-heading output-heading"><span class="section-step">2</span><span>输出设置</span></div>
          <el-form-item v-if="formData.mode === 'manual'" label="" class="choice-form-item">
            <div class="choice-label">输出到表格</div>
            <el-radio-group v-model="formData.targetType" class="choice-radio-group">
              <el-radio value="new">新建表格</el-radio>
              <el-radio value="existing">使用现有表格</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item v-if="formData.mode === 'manual' && formData.targetType === 'existing'" label="">
            <div class="c-label">选择现有表格</div>
            <el-select v-model="formData.targetTableId" placeholder="请选择" style="width: 100%">
              <el-option v-for="table in tableOptions" :key="table.id" :label="table.name" :value="table.id" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="formData.mode === 'manual' && formData.targetType === 'existing'" label="" class="choice-form-item">
            <div class="choice-label">数据写入方式</div>
            <el-radio-group v-model="formData.writeMode" class="choice-radio-group" :disabled="!outputConfigReady">
              <el-radio value="upsert">更新或新增</el-radio>
              <el-radio value="append">始终新增</el-radio>
            </el-radio-group>
          </el-form-item>

          <div class="mapping-accordion fields-accordion">
            <div class="field-selection-title"><span class="ui-disclosure-label">输出字段</span></div>
            <el-checkbox
              :model-value="selectedFieldKeys.length === FIELD_CONFIG.length"
              :indeterminate="selectedFieldKeys.length > 0 && selectedFieldKeys.length < FIELD_CONFIG.length"
              class="select-all-fields"
              @change="(checked) => selectedFieldKeys = checked ? FIELD_CONFIG.map(field => field.key) : []"
            >全选</el-checkbox>
            <el-checkbox-group v-model="selectedFieldKeys" class="field-checkbox-group">
              <el-checkbox v-for="field in FIELD_CONFIG" :key="field.key" :label="field.key" class="field-checkbox-item">{{ field.name }}<span v-if="field.hint" class="field-platform-hint">{{ field.hint }}</span></el-checkbox>
            </el-checkbox-group>
          </div>

          <div v-if="formData.mode === 'table' || (formData.mode === 'manual' && formData.targetType === 'existing')" class="mapping-accordion">
            <button type="button" class="mapping-accordion-trigger" :aria-expanded="mappingExpanded" @click="mappingExpanded = !mappingExpanded">
              <span class="mapping-accordion-label ui-disclosure-label">字段映射 <span class="mapping-optional ui-disclosure-meta">（可选）</span> <span class="mapping-status ui-disclosure-meta">{{ mappingStatus }}</span></span>
              <span class="mapping-chevron" :class="{ 'is-expanded': mappingExpanded }" aria-hidden="true"></span>
            </button>
            <div v-show="mappingExpanded" class="mapping-accordion-panel">
              <div v-if="tableConfigLoading" class="sub-hint">正在加载表格配置...</div>
              <template v-else>
                <p class="mapping-note">同名字段将自动写入；不同名时请在下方指定目标列。未映射且没有同名列时，将自动新建同名列。</p>
                <div v-for="(mapping, index) in mappingDraft" :key="`${mapping.source_key}-${index}`" class="mapping-row">
                  <el-select v-model="mapping.source_key" :disabled="!outputConfigReady" placeholder="选择输出字段" size="small"><el-option v-for="field in mappingSourceFields(index)" :key="field.key" :label="field.name" :value="field.key" :disabled="field.disabled" /></el-select>
                  <span class="mapping-arrow">→</span>
                  <el-select v-model="mapping.target_field_id" :disabled="!outputConfigReady" placeholder="选择目标字段" size="small"><el-option v-for="field in getMappingTargetFields(mappingDraft, index)" :key="field.id" :label="field.name" :value="field.id" :disabled="field.disabled" /></el-select>
                  <el-button link type="danger" class="mapping-delete" @click="mappingDraft.splice(index, 1)" :disabled="!outputConfigReady">删除</el-button>
                </div>
                <div class="mapping-actions"><el-button link type="primary" @click="mappingDraft.push({ source_key: '', target_field_id: '' })" :disabled="!outputConfigReady">+ 添加字段映射</el-button></div>
              </template>
            </div>
          </div>

          <el-form-item v-if="!productDetail" label="" class="choice-form-item">
            <div class="choice-label">执行方式</div>
            <el-radio-group v-model="formData.executionMode" class="choice-radio-group">
              <el-radio value="immediate">立即执行</el-radio>
              <el-radio value="schedule">定时任务</el-radio>
            </el-radio-group>
          </el-form-item>
        </div>
      </el-form>

      </div>

      <div v-if="formData.executionMode === 'immediate'" class="action-group">
        <el-button
          class="commit-btn"
          :class="{ 'is-running': loading }"
          :loading="stopRequested"
          :disabled="stopRequested || noticeRequiresReopen"
          @click="handleTaskAction"
        >{{ stopRequested ? '正在停止…' : loading ? '停止任务' : noticeRequiresReopen ? '请重新进入插件' : '立即执行' }}</el-button>
        <p v-if="taskNotice" class="sub-hint">{{ taskNotice }}</p>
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

        <div class="action-group">
          <el-button color="#a8071a" class="commit-btn" :loading="taskDialogLoading" @click="saveTask">保存定时任务</el-button>
        </div>
      </div>
    </div>

    <TaskExecutionResult :result="latestExecutionResult" />

    <div v-if="!productDetail" class="task-manager">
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
                  :class="{ active: task.enabled }"
                  @click.stop="toggleTaskStatus(task)"
                ></div>
                <span class="task-card-switch-label">{{ task.enabled ? '开启' : '关闭' }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Toast 提示 -->
    <TaskFeedback :visible="toastVisible" :text="toastText" :kind="toastType" />

    <el-dialog
      v-if="!productDetail"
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
          <div class="group-label">作品链接来源</div>
          <el-radio-group
            v-model="taskDialogForm.mode"
            class="radio-block dialog-source-mode-radio"
            @change="(mode) => {
              if (mode === 'table') {
                taskDialogForm.targetType = 'current';
              } else if (taskDialogForm.targetType === 'current') {
                taskDialogForm.targetType = 'new';
              }
            }"
          >
            <el-radio value="table">从表格选取</el-radio>
            <el-radio value="manual">手动输入</el-radio>
          </el-radio-group>

          <el-form label-position="top">
            <template v-if="taskDialogForm.mode === 'table'">
              <el-form-item>
                <div class="c-label">作品链接所在字段</div>
                <el-select
                  v-model="taskDialogForm.videoLinkFieldId"
                  :loading="fieldListLoading"
                  :disabled="fieldListLoading || loading || taskDialogLoading"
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
                <div class="sub-hint warning-text">定时任务不支持“执行选中行”。</div>
              </el-form-item>
              <InputFilterEditor ref="taskInputFilterEditor" v-model="taskDialogForm.inputFilter" :source-table-id="taskDialogForm.sourceTableId" />
            </template>

            <template v-else>
              <el-form-item>
                <div class="c-label">目标表格</div>
                <el-radio-group v-model="taskDialogForm.targetType" class="radio-block">
                  <el-radio value="new">新建表格</el-radio>
                  <el-radio value="existing">使用现有表格</el-radio>
                </el-radio-group>
              </el-form-item>

              <el-form-item v-if="taskDialogForm.targetType === 'existing'">
                <div class="c-label">选择现有表格</div>
                <el-select v-model="taskDialogForm.targetTableId" placeholder="请选择" style="width: 100%" @change="loadTaskTableOutputConfig(taskDialogForm.targetTableId)">
                  <el-option v-for="table in tableOptions" :key="table.id" :label="table.name" :value="table.id" />
                </el-select>
              </el-form-item>
            <div v-if="taskDialogForm.targetType === 'existing' && (taskOutputLoading || taskOutputError)" class="table-config-feedback sub-hint" role="status" aria-live="polite">
              <template v-if="taskOutputLoading">
                <svg class="table-config-spinner" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="42 16" /></svg>
                <span>正在加载表格配置…</span>
              </template>
              <template v-else>
                <span>{{ taskOutputError }}</span>
                <el-button link type="primary" size="small" @click="loadTaskTableOutputConfig(taskDialogForm.targetTableId)">重试</el-button>
              </template>
            </div>


              <el-form-item>
                <div class="c-label">作品链接</div>
                <el-input
                  v-model="taskDialogForm.manualUrls"
                  type="textarea"
                  :rows="4"
                  placeholder="请输入作品链接，支持批量输入（多个链接请换行或用逗号分隔）"
                />
              </el-form-item>
            </template>

            <el-form-item>
              <div class="c-label">选择需要的字段</div>
              <el-checkbox-group v-model="taskDialogForm.selectedFieldKeys" class="field-checkbox-group">
                <el-checkbox
                  v-for="field in FIELD_CONFIG"
                  :key="field.key"
                  :label="field.key"
                  class="field-checkbox-item"
                >
                  {{ field.name }}<span v-if="field.hint" class="field-platform-hint">{{ field.hint }}</span>
                </el-checkbox>
              </el-checkbox-group>
            </el-form-item>
            <el-form-item v-if="taskDialogForm.targetType === 'existing'">
              <div class="c-label">数据写入方式</div>
              <el-radio-group :disabled="!taskOutputConfigReady" v-model="taskDialogForm.writeMode" class="radio-block">
                <el-radio value="upsert">更新或新增</el-radio>
                <el-radio value="append">始终新增</el-radio>
              </el-radio-group>
            </el-form-item>

            <div v-if="taskDialogForm.targetType === 'current' && (taskOutputLoading || taskOutputError)" class="table-config-feedback sub-hint" role="status" aria-live="polite">
              <template v-if="taskOutputLoading">
                <svg class="table-config-spinner" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="42 16" /></svg>
                <span>正在加载表格配置…</span>
              </template>
              <template v-else>
                <span>{{ taskOutputError }}</span>
                <el-button link type="primary" size="small" @click="loadTaskTableOutputConfig(taskDialogForm.sourceTableId || taskDialogForm.resolvedTargetTableId || mainOutputTableId)">重试</el-button>
              </template>
            </div>
<div v-if="taskDialogForm.targetType === 'current' || (taskDialogForm.mode === 'manual' && taskDialogForm.targetType === 'existing')" class="mapping-accordion">
              <button type="button" class="mapping-accordion-trigger" :aria-expanded="mappingExpanded" @click="mappingExpanded = !mappingExpanded">
                <span class="mapping-accordion-label ui-disclosure-label">字段映射 <span class="mapping-optional ui-disclosure-meta">（可选）</span></span>
                <span class="mapping-chevron" :class="{ 'is-expanded': mappingExpanded }" aria-hidden="true"></span>
              </button>
              <div v-show="mappingExpanded" class="mapping-accordion-panel">
                <p class="mapping-note">同名字段将自动写入；不同名时请在下方指定目标列。</p>
                <div v-for="(mapping, index) in taskDialogForm.fieldMappings" :key="`${mapping.source_key}-${index}`" class="mapping-row">
                  <el-select :disabled="!taskOutputConfigReady" v-model="mapping.source_key" placeholder="选择输出字段" size="small"><el-option v-for="field in taskMappingSourceFields(index)" :key="field.key" :label="field.name" :value="field.key" :disabled="field.disabled" /></el-select>
                  <span class="mapping-arrow">→</span>
                  <el-select :disabled="!taskOutputConfigReady" v-model="mapping.target_field_id" placeholder="选择目标字段" size="small"><el-option v-for="field in getMappingTargetFields(taskDialogForm.fieldMappings, index, taskTableFieldOptions)" :key="field.id" :label="field.name" :value="field.id" :disabled="field.disabled" /></el-select>
                  <el-button :disabled="!taskOutputConfigReady" link type="danger" class="mapping-delete" @click="taskDialogForm.fieldMappings.splice(index, 1)">删除</el-button>
                </div>
                <div class="mapping-actions"><el-button :disabled="!taskOutputConfigReady" link type="primary" @click="taskDialogForm.fieldMappings.push({ source_key: '', target_field_id: '' })">+ 添加字段映射</el-button></div>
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
  gap: 8px;
  align-items: center;
  min-height: 48px;
  padding: 0 8px;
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
  font-size: var(--app-font-size-emphasis);
  font-weight: var(--app-font-weight-semibold);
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
  font-family: var(--app-font-family);
}
.product-detail-config,
.product-detail-config > .form {
  display: flex;
  flex-direction: column;
  gap: var(--app-space-group);
}
.product-detail-config > .section-heading,
.product-detail-config > .choice-group,
.product-detail-config > .form > .el-form-item,
.product-detail-config > .form > .input-filter {
  margin: 0;
}
.product-detail-config > .form > .output-config {
  margin-top: calc(var(--app-space-section) - var(--app-space-group));
}
.mode-switch {
  display: flex;
  gap: 0;
  margin-bottom: 20px;
  background: #F7F8FA;
  border-radius: 6px;
  padding: 4px;
  border: 1px solid #E5E6EB;
}
.choice-group {
  margin-bottom: 12px;
}
.group-label {
  margin-bottom: 8px;
  color: #4E5969;
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  line-height: 20px;
}
.choice-label {
  margin-bottom: var(--app-space-control);
  color: #1D2129;
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  line-height: 20px;
}
.choice-form-item :deep(.el-form-item__content) {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}
.choice-radio-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  width: 100%;
}
.choice-radio-group :deep(.el-radio) {
  margin-right: 0;
  min-height: 28px;
}
.choice-radio-group :deep(.el-radio__input) {
  margin-right: 8px;
}
.choice-radio-group :deep(.el-radio__inner) {
  width: 16px;
  height: 16px;
  border-color: #E5E6EB;
  background: #FFFFFF;
}
.choice-radio-group :deep(.el-radio:hover .el-radio__inner) {
  border-color: #86909C;
}
.choice-radio-group :deep(.el-radio__input.is-checked .el-radio__inner) {
  border-color: #A8071A;
  background: #FFFFFF;
  border-width: 4px;
}
.choice-radio-group :deep(.el-radio__inner::after) {
  display: none;
}
.choice-radio-group :deep(.el-radio__label) {
  padding-left: 0;
  color: #1D2129;
  font-size: var(--app-font-size-body);
  font-family: inherit;
  font-weight: var(--app-font-weight-regular);
  line-height: 20px;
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
.output-heading { margin-top: 20px; padding-top: 16px; border-top: 1px solid #F0F1F3; }
.fields-accordion { margin-top: 12px; }
.mode-tab {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px 0;
  font-size: var(--app-font-size-small);
  font-weight: var(--app-font-weight-medium);
  color: #4E5969;
  background: transparent;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  transition: all 0.2s ease;
  line-height: 20px;
}
.mode-tab:hover {
  color: #1D2129;
}
.mode-tab.active {
  background: #FFFFFF;
  color: #A8071A;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
}
.form :deep(.el-form-item__label) {
  font-size: var(--app-font-size-body);
  color: #1d2129;
  margin-bottom: 8px;
}
.form :deep(.el-form-item__content) {
  font-size: var(--app-font-size-body);
}
.action-group {
  margin-top: 8px;
}

.schedule-inline-panel {
  margin-top: 16px;
  padding: 16px;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
  background: #FFFFFF;
}

.time-setting-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.time-setting-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  width: 100%;
}

.commit-btn { margin-top: 0; }
.c-label {
  display: flex;
  align-items: center;
  margin-bottom: 8px;
  color: #1D2129;
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  line-height: 20px;
}

.label-help-link {
  margin-left: 8px;
  font-size: var(--app-font-size-caption);
  color: #A8071A;
  line-height: 20px;
  text-decoration: none;
}

.label-help-link:hover {
  color: #C41D2C;
  text-decoration: underline;
}

.field-stack {
  width: 100%;
}
.status-switch-item {
  display: flex;
  align-items: center;
  gap: 12px;
}

.status-switch-item :deep(.el-form-item__content) {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: nowrap;
}

.radio-block {
  width: 100%;
}
.help-icon {
  width: 16px;
  height: 16px;
  margin-left: 4px;
}

/* 自定义单选框组样式 */
.custom-radio-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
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
  font-family: inherit;
  font-weight: var(--app-font-weight-regular);
  color: #1D2129;
  line-height: 20px;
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

.range-unit {
  margin-left: 8px;
  color: #4E5969;
  font-size: var(--app-font-size-body);
  font-family: inherit;
  font-weight: var(--app-font-weight-regular);
  line-height: 20px;
  white-space: nowrap;
}

/* 自定义步进输入框 */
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
  font-family: inherit;
  font-weight: var(--app-font-weight-regular);
  color: #1D2129;
  border: none;
  outline: none;
  background: transparent;
  text-align: center;
  line-height: 30px;
  -moz-appearance: textfield;
}

.custom-stepper-input input::-webkit-outer-spin-button,
.custom-stepper-input input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.field-selection-content {
  display: block;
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

.field-checkbox-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  width: 100%;
}

.field-platform-hint {
  margin-left: 6px;
  color: #86909c;
  font-size: 12px;
  font-weight: 400;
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
  font-family: inherit;
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-regular);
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

.field-checkbox-group :deep(.el-checkbox__input.is-checked + .el-checkbox__label) {
  color: #1D2129;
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

.mapping-row :deep(.el-select__wrapper) {
  min-height: 36px;
  height: 36px;
  padding: 0 12px;
  border-radius: 6px;
  box-shadow: 0 0 0 1px #E5E6EB inset;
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

.mapping-save-status {
  color: #86909C;
  font-size: var(--app-font-size-caption);
  line-height: 20px;
}

.mapping-save-status.is-error {
  color: #F53F3F;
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

.stepper-btn:disabled:hover {
  background: transparent;
}

.task-manager {
  margin-top: 0;
  padding: 0;
  overflow: hidden;
}

.task-manager-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px;
  cursor: pointer;
  transition: background 0.2s ease;
  border-bottom: 1px solid transparent;
}

.task-manager-header:hover {
  background: #F7F8FA;
}

.task-manager-header.expanded {
  border-bottom-color: #E5E6EB;
}

.task-manager-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.task-manager-header-left svg {
  width: 18px;
  height: 18px;
  color: #86909C;
  transition: color 0.2s ease;
}

.task-manager-header:hover .task-manager-header-left svg {
  color: #4E5969;
}

.task-manager-header-left span {
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  color: #1D2129;
  line-height: 22px;
}

.task-count {
  font-size: var(--app-font-size-caption);
  color: #86909C;
  background: #F7F8FA;
  padding: 4px 8px;
  border-radius: 10px;
  border: 1px solid #E5E6EB;
  line-height: 18px;
}

.expand-arrow {
  width: 16px;
  height: 16px;
  color: #86909C;
  transition: transform 0.2s ease, color 0.2s ease;
  display: flex;
  align-items: center;
  justify-content: center;
}

.expand-arrow svg {
  width: 100%;
  height: 100%;
}

.task-manager-header:hover .expand-arrow {
  color: #4E5969;
}

.task-manager-header.expanded .expand-arrow {
  transform: rotate(180deg);
}

.task-list {
  display: none;
  padding: 12px 16px 16px;
}

.task-list.active {
  display: block;
  animation: slideDown 0.2s ease;
}

.task-card {
  background: #FFFFFF;
  border: 1px solid #E5E6EB;
  border-radius: 6px;
  padding: 16px;
  margin-bottom: 8px;
  transition: border-color 0.2s ease;
}

.task-card:last-child {
  margin-bottom: 0;
}

.task-card:hover {
  border-color: #D93648;
}

.task-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.task-card-title {
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  color: #1D2129;
  line-height: 22px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.task-card-desc,
.task-card-meta,
.empty-state,
.sub-hint {
  font-size: var(--app-font-size-small);
  line-height: 20px;
  color: #86909C;
}

.task-card-actions {
  display: flex;
  gap: 8px;
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid #E5E6EB;
  flex-wrap: wrap;
}

.task-card-switch-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.task-card-switch {
  position: relative;
  width: 36px;
  height: 20px;
  background: #E5E6EB;
  border-radius: 10px;
  cursor: pointer;
  transition: background 0.2s ease;
}

.task-card-switch.active {
  background: #A8071A;
}

.task-card-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  background: #FFFFFF;
  border-radius: 50%;
  transition: transform 0.2s ease;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
}

.task-card-switch.active::after {
  transform: translateX(16px);
}

.task-card-switch-label {
  font-size: var(--app-font-size-caption);
  color: #86909C;
  line-height: 18px;
}

.empty-state {
  padding: 32px 0;
  text-align: center;
}

@keyframes slideDown {
  from { opacity: 0; transform: translateY(-8px); }
  to { opacity: 1; transform: translateY(0); }
}

.task-dialog-section + .task-dialog-section {
  margin-top: 16px;
}

.task-dialog-card {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.task-dialog-scroll {
  max-height: min(70vh, 620px);
  overflow-y: auto;
  padding-right: 2px;
}

.task-dialog-title {
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  color: #1D2129;
  line-height: 20px;
  margin-bottom: 12px;
}

.grid-two {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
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

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}

.warning-text {
  color: #A8071A;
}

.deadline-setting-grid {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px;
  width: 100%;
}

.deadline-radio-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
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
}

:deep(.schedule-edit-dialog .el-dialog) {
  width: min(370px, calc(100vw - 24px)) !important;
  max-width: calc(100vw - 24px);
  border-radius: 10px;
  overflow: hidden;
}

:deep(.schedule-edit-dialog .el-dialog__header) {
  padding: 16px;
  margin-right: 0;
  border-bottom: 1px solid #E5E6EB;
}

:deep(.schedule-edit-dialog .el-dialog__title) {
  font-size: var(--app-font-size-emphasis);
  font-weight: var(--app-font-weight-semibold);
  color: #1D2129;
}

:deep(.schedule-edit-dialog .el-dialog__body) {
  padding: 16px 20px;
  background: #FFFFFF;
}

:deep(.schedule-edit-dialog .el-dialog__footer) {
  padding: 0 20px 16px;
  background: #FFFFFF;
}

/* Toast 样式 */
.toast-wrap {
  width: max-content;
  max-width: calc(100vw - 32px);
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%) scale(0.95);
  z-index: 9999;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.3s ease, transform 0.3s ease;
}

.toast-wrap.show {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}

.toast {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  background: #FFFFFF;
  border: 1px solid #E5E6EB;
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  font-size: var(--app-font-size-body);
  font-weight: var(--app-font-weight-medium);
  color: #1D2129;
  line-height: 22px;
  max-width: calc(100vw - 32px);
  box-sizing: border-box;
  white-space: normal;
  overflow-wrap: anywhere;
}

.toast-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.toast-loading .toast-icon {
  animation: spin 0.8s linear infinite;
  color: #A8071A;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

</style>

<style scoped src="../assets/output-layout.css"></style>
