const normalizeOption = value => String(value || '').trim().toLowerCase();

// 列表和编辑表单使用同一套周期选项，兼容历史任务的周期名和复数单位。
function normalizeTaskSchedule(schedule) {
  const type = normalizeOption(schedule.repeat_type || schedule.raw_repeat_type || 'none');
  const unit = normalizeOption(schedule.freq_unit);
  return {
    ...schedule,
    repeat_type: type === 'interval' ? 'custom' : type === 'once' ? 'none' : type,
    freq_unit: unit.replace(/s$/, ''),
  };
}

export const REPEAT_TYPE_OPTIONS = [
  { value: 'none', label: '不重复' },
  { value: 'hourly', label: '每小时重复' },
  { value: 'daily', label: '每天重复' },
  { value: 'weekly', label: '每周重复' },
  { value: 'monthly', label: '每月重复' },
  { value: 'yearly', label: '每年重复' },
  { value: 'workday', label: '周一到周五重复' },
  { value: 'custom', label: '自定义' },
];

export const FREQ_NUM_OPTIONS = Array.from({ length: 30 }, (_, index) => ({
  value: index + 1,
  label: `每 ${index + 1}`,
}));

export const FREQ_UNIT_OPTIONS = [
  { value: 'hour', label: '小时' },
  { value: 'day', label: '天' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' },
];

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

// 调度接口按固定 UTC+8 解析日期和时间，插件所在时区可能不同。
const beijingTime = date => new Date(date.getTime() + 8 * 60 * 60_000);

export function getDefaultDeadlineDate(now = new Date()) {
  const date = beijingTime(now);
  date.setUTCFullYear(date.getUTCFullYear() + 2);
  return date.toISOString().slice(0, 10);
}

export function getDefaultScheduleForm(now = new Date()) {
  const start = new Date(now.getTime() + 5 * 60_000);
  const trigger = beijingTime(start).toISOString();
  return {
    personalBaseToken: '',
    enabled: true,
    triggerDate: trigger.slice(0, 10),
    triggerTime: trigger.slice(11, 16),
    repeatType: 'none',
    freqNum: 1,
    freqUnit: 'day',
    deadlineType: 'date',
    deadlineDate: getDefaultDeadlineDate(start),
  };
}

// 旧任务可能只保存了输出列。显式勾选优先，避免把用于匹配的列也勾上。
export function getTaskFieldKeys(snapshot) {
  const selected = snapshot.selected_field_keys;
  if (Array.isArray(selected) && selected.length) return [...selected];
  return Array.isArray(snapshot.output_fields)
    ? snapshot.output_fields.map(field => field?.key).filter(Boolean)
    : [];
}

// 历史快照按执行器规则补值。新建表单仍默认前 5 行。
export function getTaskSource(snapshot) {
  return {
    mode: normalizeOption(snapshot.mode) || 'table',
    scope: normalizeOption(snapshot.scope) || 'all',
    rowCount: Math.max(1, Math.trunc(snapshot.row_count) || 1),
  };
}

export function getTaskTarget(task, fallbackType) {
  const snapshot = task.snapshot || {};
  const plugin = task.plugin_type || snapshot.plugin_type;
  const type = normalizeOption(snapshot.target_type);
  if (plugin === 'blogger_info' && normalizeOption(snapshot.mode) === 'table') {
    return { targetType: 'current', targetTableId: '' };
  }
  // 作者作品只有新建和已有表两种选项。旧任务的当前表固定为原来源表。
  if (plugin === 'profile_fetch' && type === 'current') {
    return { targetType: 'existing', targetTableId: snapshot.source_table_id || '' };
  }
  // 显式清空和新建都不回填旧表。
  const { target_table_id: id = snapshot.resolved_target_table_id } = snapshot;
  const targetType = type || (id ? 'existing' : fallbackType);
  return { targetType, targetTableId: targetType === 'existing' ? id || '' : '' };
}

export function getEditTaskForm(task, defaults) {
  const schedule = normalizeTaskSchedule(task.schedule || {});
  const snapshot = task.snapshot || {};
  const keys = getTaskFieldKeys(snapshot);
  const options = new Map(defaults.outputOptions.map(field => [field.key, field]));
  // 只有勾选项时，执行器按 key 写列。保留原定义，避免只改时间也改变列名或类型。
  const fields = Array.isArray(snapshot.output_fields) && snapshot.output_fields.length
    ? snapshot.output_fields : keys.map(key => ({ key }));
  for (const field of fields) {
    const key = field?.key;
    const current = options.get(key);
    if (!current && !keys.includes(key)) continue;
    options.set(key, {
      ...current, key, name: field.name || key, type: field.type ?? current?.type, savedField: field,
    });
  }
  const { mode, scope, rowCount } = getTaskSource(snapshot);
  const source = mode === 'table' ? snapshot : null;
  return {
    ...defaults,
    outputOptions: [...options.values()],
    mode,
    sourceTableId: source?.source_table_id || '',
    sourceTableName: source?.source_table_name || '',
    sourceViewId: source ? source.source_view_id || '' : null,
    sourceViewName: source?.source_view_name || '',
    scope,
    rowCount,
    manualUrls: snapshot.manual_urls || '',
    // 历史手动任务可能显式限制执行条数，编辑时不要扩大执行范围。
    manualLimit: mode === 'manual' && scope === 'n' ? rowCount : null,
    defaultWriteMode: snapshot.default_write_mode || 'append',
    ...getTaskTarget(task, defaults.targetType),
    personalBaseToken: task.personal_base_token || '',
    enabled: task.enabled ?? schedule.enabled ?? true,
    triggerDate: schedule.trigger_date || '',
    triggerTime: schedule.trigger_time || '09:00',
    repeatType: schedule.repeat_type,
    freqNum: schedule.freq_num || 1,
    freqUnit: schedule.freq_unit || 'day',
    deadlineType: schedule.deadline_type || 'never',
    deadlineDate: schedule.deadline_date || '',
    selectedFieldKeys: keys.length ? keys : defaults.selectedFieldKeys,
  };
}

// 旧表格任务的空视图表示全表。新建或从手动输入切到表格时才使用活动视图。
export function getTaskSourceView(table, viewId) {
  if (viewId === '') return null;
  return viewId ? table.getViewById(viewId) : table.getActiveView();
}

export async function readScheduleSource(base, config, linkFieldId) {
  const selection = await base.getSelection();
  const baseId = selection.baseId || '';
  if (config.mode !== 'table') {
    return { baseId, sourceTableId: '', sourceTableName: '', sourceViewId: '', sourceViewName: '', linkFieldName: '' };
  }

  const { sourceTableId, sourceViewId } = config;
  let table;
  try {
    table = sourceTableId ? await base.getTableById(sourceTableId) : await base.getActiveTable();
  } catch {
    throw new Error(sourceTableId
      ? `无法访问任务来源表「${config.sourceTableName || sourceTableId}」，请检查该表是否存在及访问权限。`
      : '请先打开目标数据表，再保存定时任务。');
  }
  // 切表后下拉选项可能仍属于上一张表，按实际来源表校验链接列。
  const fields = await table.getFieldMetaList();
  const linkField = fields.find(field => field.id === linkFieldId);
  if (!linkField) {
    const label = config.videoLinkFieldId ? '作品链接' : '作者主页链接';
    throw new Error(`来源表中找不到所选字段，请重新选择${label}字段`);
  }
  const view = await getTaskSourceView(table, sourceViewId);
  return {
    baseId,
    sourceTableId: table.id || selection.tableId || '',
    sourceTableName: await table.getName(),
    sourceViewId: sourceViewId ?? view.id ?? selection.viewId ?? '',
    sourceViewName: view?.getName ? await view.getName() : config.sourceViewName || '',
    linkFieldName: linkField.name,
  };
}

export function buildTaskInput(config, parseManualUrls) {
  if (config.mode === 'manual') {
    return {
      manual_urls: parseManualUrls(config.manualUrls).join('\n'),
      scope: config.manualLimit ? 'n' : 'all',
      ...(config.manualLimit ? { row_count: config.manualLimit } : {}),
    };
  }
  return { scope: config.scope, row_count: Number(config.rowCount) || 5 };
}

export function buildTaskOutput({ selectedFieldKeys, outputOptions = [] }, fields, idKey) {
  const output = fields.map(({ key, name, type, savedField }) => savedField || { key, name, type });
  // 匹配列可以不勾选，但丢失其定义会使 upsert 新建列和重复记录。
  for (const key of [idKey, 'social_type']) {
    const saved = outputOptions.find(field => field.key === key)?.savedField;
    if (saved && !output.some(field => field.key === key)) output.push(saved);
  }
  return { selected_field_keys: [...selectedFieldKeys], output_fields: output };
}

export function getScheduleError(config, taskId) {
  if (!config.triggerTime) return '请选择触发时间';
  if (config.repeatType !== 'hourly' && !config.triggerDate) return '请选择触发日期';
  if (!taskId && config.enabled && config.repeatType === 'none') {
    const start = Date.parse(`${formatDateValue(config.triggerDate)}T${normalizeTimeValue(config.triggerTime)}:00+08:00`);
    if (!Number.isFinite(start) || start < Math.floor(Date.now() / 1000) * 1000) {
      return '单次任务的触发时间已过，请选择未来的时间';
    }
  }
  if (config.repeatType === 'custom' && config.deadlineType === 'date') {
    if (!config.deadlineDate) return '请选择截止日期';
    if (formatDateValue(config.deadlineDate) < formatDateValue(config.triggerDate)) {
      return '截止日期不能早于首次触发日期';
    }
  }
  return '';
}

export function buildTaskSchedule(config) {
  const custom = config.repeatType === 'custom';
  return {
    trigger_date: config.repeatType === 'hourly' ? '' : formatDateValue(config.triggerDate),
    trigger_time: normalizeTimeValue(config.triggerTime),
    repeat_type: config.repeatType,
    freq_num: custom ? Number(config.freqNum) || 1 : 1,
    freq_unit: custom ? config.freqUnit : '',
    deadline_type: custom ? config.deadlineType : '',
    deadline_date: custom && config.deadlineType === 'date' ? formatDateValue(config.deadlineDate) : '',
    enabled: !!config.enabled,
  };
}

export function buildScheduleTaskPayload(config, snapshot, defaultName, taskId) {
  // 无共享配置时只为本任务保留默认写入方式，不改变同表其他任务。
  if (snapshot.target_type === 'existing' && (config.defaultWriteMode || config.writeMode) === 'upsert') {
    snapshot.default_write_mode = 'upsert';
  }
  return {
    plugin_type: snapshot.plugin_type,
    ...(taskId ? {} : { name: snapshot.resolved_target_table_name || defaultName }),
    personal_base_token: config.personalBaseToken.trim(),
    base_id: snapshot.base_id,
    schedule: buildTaskSchedule(config),
    snapshot,
  };
}

export function buildTaskTimeText(task) {
  const schedule = normalizeTaskSchedule(task.schedule || {});
  const time = schedule.trigger_time || '-';
  const start = `${schedule.trigger_date || '-'} ${time}`;
  if (schedule.repeat_type === 'custom') {
    const unit = FREQ_UNIT_OPTIONS.find(item => item.value === schedule.freq_unit)?.label || schedule.freq_unit;
    const deadline = schedule.deadline_type === 'date' && schedule.deadline_date
      ? `截止 ${schedule.deadline_date}`
      : '永不结束';
    return `${start} · 每 ${schedule.freq_num || 1}${unit}，${deadline}`;
  }
  const label = REPEAT_TYPE_OPTIONS.find(item => item.value === schedule.repeat_type)?.label || schedule.repeat_type || '-';
  return `${schedule.repeat_type === 'hourly' ? time : start} · ${label}`;
}
