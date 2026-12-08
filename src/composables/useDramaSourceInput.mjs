import { onMounted, onUnmounted, ref, watch } from 'vue';
import { bitable, FieldType } from '@lark-base-open/js-sdk';
import { extractCellLink, parseManualUrls } from '../utils/sourceLinks.mjs';
import { readRecordIds, readSourceRows } from '../utils/sourceTableRows.mjs';

export function useDramaSourceInput({ form, kind, isBusy, assertMounted }) {
  const sourceFields = ref([]), sourceLoading = ref(false), sourceError = ref('');
  let disposed = false, readId = 0, sourceTableId = '', sourceViewId = '', sourceFieldName = '';
  let unsubscribe;
  const allowed = field => field.type === FieldType.Text || (kind !== 'search' && field.type === FieldType.Url);
  const loadSourceFields = async (context) => {
    if (disposed || form.value.inputMode !== 'table') return;
    const id = ++readId;
    const owns = () => !disposed && id === readId && form.value.inputMode === 'table';
    const previousId = form.value.sourceFieldId;
    const previousName = sourceFields.value.find(field => field.id === previousId)?.name || sourceFieldName;
    sourceLoading.value = true; sourceError.value = '';
    try {
      const table = context?.table || await bitable.base.getActiveTable(); if (!owns()) return;
      const view = context?.view || await table.getActiveView(); if (!owns()) return;
      const fields = await view.getFieldMetaList(); if (!owns()) return;
      const sameTable = !sourceTableId || table.id === sourceTableId;
      sourceFields.value = fields.filter(allowed);
      const matching = sourceFields.value.filter(field => field.name === previousName);
      form.value.sourceFieldId = sameTable && sourceFields.value.some(field => field.id === previousId)
        ? previousId : matching.length === 1 ? matching[0].id : '';
      sourceFieldName = sourceFields.value.find(field => field.id === form.value.sourceFieldId)?.name || previousName;
      sourceTableId = table.id; sourceViewId = view.id;
      return { table, view };
    } catch (error) {
      if (owns()) { sourceFields.value = []; sourceError.value = error?.message || '读取输入字段失败，请重试'; }
    } finally { if (owns()) sourceLoading.value = false; }
  };
  watch(() => form.value.inputMode, mode => {
    ++readId; sourceLoading.value = false;
    if (mode === 'table' && !isBusy()) void loadSourceFields();
  });
  onMounted(() => {
    unsubscribe = bitable.base.onSelectionChange(({ data }) => {
      if (disposed || isBusy() || form.value.inputMode !== 'table') return;
      if (data?.tableId !== sourceTableId || data?.viewId !== sourceViewId) void loadSourceFields();
    });
  });
  onUnmounted(() => { disposed = true; ++readId; unsubscribe?.(); });

  const readInputs = async input => {
    if (input.inputMode !== 'table') {
      return { manualUrls: parseManualUrls(kind === 'search' ? input.keyword : input.detailInput) };
    }
    if (input.scope === 'n' && (!Number.isInteger(input.rowCount) || input.rowCount < 1 || input.rowCount > 100)) {
      throw new Error('输入行数须为1到100的整数');
    }
    if (!['n', 'selected', 'all'].includes(input.scope)) throw new Error('请选择输入行范围');
    const table = assertMounted(await bitable.base.getActiveTable());
    const view = assertMounted(await table.getActiveView());
    const context = await loadSourceFields({ table, view }); assertMounted();
    if (!context) throw new Error(sourceError.value || '请重新读取输入字段');
    const fieldId = form.value.sourceFieldId;
    if (!fieldId || !sourceFields.value.some(field => field.id === fieldId)) throw new Error('请选择要读取的输入字段');
    const ids = await readRecordIds({ getActiveView: async () => view }, input.scope, input.rowCount,
      notice => { throw new Error(notice.message); }, assertMounted);
    const values = await readSourceRows(table, ids, fieldId, (_, value) => {
      const text = Array.isArray(value) && value.every(part => part?.type === 'text')
        ? value.map(part => part.text || '').join('') : extractCellLink(value);
      return text || null;
    }, assertMounted, { throwOnEmptyWithReadError: true });
    assertMounted();
    return { tableId: table.id, viewId: view.id, fieldId,
      manualUrls: [...new Set(values.flatMap(value => parseManualUrls(value)))] };
  };
  return { sourceFields, sourceLoading, sourceError, loadSourceFields, readInputs };
}
