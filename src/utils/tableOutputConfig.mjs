// 固定每次提交的内容；同表顺序保存，不同表互不等待或取消。
export function createTableConfigSaver(write) {
  const pending = new Map();
  return config => {
    const snapshot = JSON.parse(JSON.stringify(config));
    const key = snapshot.targetTableId;
    const previous = pending.get(key);
    const result = previous
      ? previous.catch(() => {}).then(() => write(snapshot))
      : Promise.resolve().then(() => write(snapshot));
    pending.set(key, result);
    const clear = () => { if (pending.get(key) === result) pending.delete(key); };
    result.then(clear, clear);
    return result;
  };
}

export function parseTableConfigList(data) {
  const list = Array.isArray(data) ? data : data?.list ?? data?.items;
  if (!Array.isArray(list)) throw new Error('表格配置返回格式不正确');
  return list;
}

export function applyTableOutput(form, config) {
  form.writeMode = config?.write_mode || form.defaultWriteMode || 'upsert';
  form.originalOutput = config || { write_mode: form.writeMode, field_mappings: [] };
  const rows = form.originalOutput.field_mappings;
  return Array.isArray(rows) ? rows.map(item => ({ ...item })) : [];
}

export function getTaskOutputDraft(config, targetFieldOptions, snapshot, configTableId) {
  const { targetType, targetTableId, writeMode, fieldMappings } = config;
  if (targetType !== 'current' && targetType !== 'existing') return null;
  if (fieldMappings.some(item => !item.source_key || !item.target_field_id)) {
    throw new Error('请完成字段映射后再保存任务');
  }
  const resolvedTargetTableId = targetType === 'current' ? snapshot.resolved_target_table_id : '';
  // 以点击保存时的表为准，构造任务期间刚加载完的配置不能给旧草稿放行。
  if (targetType === 'existing' && configTableId !== targetTableId) {
    throw new Error('输出表配置尚未加载完成，请加载完成后再保存');
  }
  if (targetType === 'current' && configTableId !== resolvedTargetTableId) {
    throw new Error('来源表已变化，请重新加载该表的字段映射后再保存');
  }
  return { targetType, targetTableId, resolvedTargetTableId, writeMode, fieldMappings, targetFieldOptions };
}

// 列改名和映射顺序不影响实际写入。
function sameTableOutput(draft, saved) {
  if (draft.targetType !== 'current' && draft.writeMode !== (saved?.write_mode || 'upsert')) return false;
  const mappings = saved?.field_mappings || [];
  return draft.fieldMappings.length === mappings.length && mappings.every(({ source_key, target_field_id }) =>
    draft.fieldMappings.some(item => item.source_key === source_key && item.target_field_id === target_field_id)
  );
}

// 自动保存和定时提交都比较同表排队中的最新值，避免快速改回原值时漏存。
export async function saveTableDraft(config, { form, tableId, pending, persist, taskOutput, cached, main }) {
  const key = config.targetTableId;
  const original = form.originalOutput?.saveFailed ? cached : form.originalOutput || cached;
  const previous = pending.get(key);
  const baseline = previous?.config || original;
  if (sameTableOutput(taskOutput || config, baseline)) return previous?.saving || true;
  const saved = { write_mode: config.writeMode, field_mappings: config.fieldMappings };
  const saving = persist(config);
  pending.set(key, { saving, config: saved, saveRevision: config.saveRevision });
  try {
    const result = await saving;
    if (tableId.value === key) {
      form.originalOutput = saved;
      if (main?.tableId.value === key) {
        // 主页面的草稿可以不同，比较基准始终是同表最后一次保存的配置。
        const draft = { ...main.form, fieldMappings: main.mappings.value };
        if (sameTableOutput(draft, main.form.originalOutput)) {
          main.mappings.value = applyTableOutput(main.form, saved);
        } else {
          main.form.originalOutput = saved;
        }
      }
    }
    return result;
  } catch (error) {
    // 其他表单可能已读到这份待保存的草稿，失败后不能把它当成已保存的值。
    saved.saveFailed = true;
    throw error;
  } finally {
    if (pending.get(key)?.saving === saving) pending.delete(key);
  }
}
