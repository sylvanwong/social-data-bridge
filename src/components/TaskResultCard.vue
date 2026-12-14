<script setup>
import { computed, ref, watch } from 'vue';
import { formatTaskResultDuration } from '../utils/taskExecutionResult.mjs';
import { summarizeTask } from '../utils/taskResultSummary.mjs';

const props = defineProps({
  result: Object, kind: { type: String, required: true },
  retryable: Boolean, busy: Boolean, settingsChanged: Boolean,
});
const emit = defineEmits(['retry', 'present']);
const card = ref(null);
const timeSlot = ref(null);
const timeFits = ref(false);
watch(timeSlot, (slot, _, onCleanup) => {
  if (!slot?.firstElementChild || typeof ResizeObserver === 'undefined') return;
  const text = slot.firstElementChild;
  const measure = () => { timeFits.value = slot.clientWidth >= text.offsetWidth; };
  const observer = new ResizeObserver(measure);
  observer.observe(slot);
  observer.observe(text);
  measure();
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
const expanded = ref(true);
const open = ref(false);
const all = ref(false);
const summary = computed(() => props.result && summarizeTask(props.result, props.kind));
const groups = computed(() => {
  let left = all.value ? Infinity : 5;
  return (summary.value?.groups || []).flatMap(group => {
    if (left <= 0) return [];
    const rows = group.rows.slice(0, left);
    left -= rows.length;
    return [{ ...group, rows, count: group.rows.length }];
  });
});
const returned = computed(() => summary.value.groups.reduce((n, group) => n + group.rows.length, 0));
watch(() => props.result, () => {
  expanded.value = true;
  open.value = all.value = false;
}, { flush: 'sync' });
watch(() => props.result, result => {
  if (!result || !card.value?.getBoundingClientRect) return;
  const rect = card.value.getBoundingClientRect();
  let bottom = window.innerHeight, top = 0;
  for (let el = card.value.parentElement; el; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === 'visible') continue;
    const bounds = el.getBoundingClientRect();
    bottom = Math.min(bottom, bounds.bottom);
    top = Math.max(top, bounds.top);
  }
  const visible = Math.min(bottom, rect.bottom) - Math.max(top, rect.top) >= 20;
  emit('present', { visible, ...summary.value, retryNotice: result.retryNotice });
}, { flush: 'post' });
</script>

<template>
  <section v-if="result" ref="card" class="result-card" aria-label="上次执行结果">
    <button class="heading" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      上次执行结果
      <span :class="summary.tone">{{ summary.label }}</span>
      <span v-if="result.executionDurationSeconds != null" ref="timeSlot" class="time">
        <span :style="{ visibility: timeFits ? 'visible' : 'hidden' }">耗时 {{ formatTaskResultDuration(result.executionDurationSeconds) }}</span>
      </span>
      <i aria-hidden="true" />
    </button>
    <div v-if="expanded" class="body" role="status">
      <p v-if="summary.written">已写入 <strong>{{ result.writtenCount }} 条{{ kind === 'suggestions' ? '推荐词' : '作品' }}</strong></p>
      <p v-for="line in summary.details" :key="line">{{ line }}</p>
      <p v-if="retryable && settingsChanged" class="muted">重试失败项将沿用上次的设置</p>
      <div v-if="returned || retryable" class="actions">
        <button v-if="returned" type="button" :aria-expanded="open" @click="open = !open">
          失败明细<i aria-hidden="true" />
        </button>
        <button v-if="retryable" type="button" :disabled="busy" @click="emit('retry')">重试失败项</button>
      </div>
      <div v-if="open" class="records">
        <div v-for="group in groups" :key="group.reason">
          <p v-if="summary.groups.length > 1 || !summary.details.some(line => line.includes(group.reason))" class="reason">
            {{ group.reason }}<span v-if="summary.groups.length > 1">（{{ group.count }}）</span>
          </p>
          <div v-for="(item, index) in group.rows" :key="index" class="row">
            <span v-if="item.row" class="muted">第 {{ item.row }} 行</span>
            <a v-if="/^https?:\/\//i.test(item.url)" :href="item.url" target="_blank" rel="noopener noreferrer">{{ item.name || item.url }}</a>
            <span v-else>{{ item.url }}</span>
          </div>
        </div>
        <button v-if="!all && returned > 5" type="button" @click="all = true">查看更多（还有 {{ returned - 5 }} 条）</button>
        <p v-if="returned < result.failed" class="muted">仅返回 {{ returned }} 条失败明细</p>
      </div>
    </div>
    <p v-if="summary.risk" class="risk">{{ summary.risk }}</p>
  </section>
</template>

<style scoped>
.result-card { min-width: 0; margin: 16px; border: 1px solid #e5e6eb; border-radius: 8px; background: white; font: 14px/20px var(--app-font-family, sans-serif); color: #1d2129; overflow-wrap: anywhere; }
button { display: flex; align-items: center; gap: 8px; background: none; border: none; margin: 0; padding: 0; cursor: pointer; color: #a8071a; font: inherit; font-size: 13px; }
button:disabled { opacity: .55; cursor: default; }
.heading { width: 100%; padding: 11px 14px; color: inherit; font-size: 14px; font-weight: 500; white-space: nowrap; }
.heading[aria-expanded=true] { border-bottom: 1px solid #e5e6eb; }
.heading span, .muted, .risk { font-size: 12px; font-weight: 400; color: #646a73; }
.heading .success { color: #087a32; }
.heading .warning, .risk { color: #a64b00; }
.heading .error { color: #b42327; }
.time { width: 0; min-width: 0; flex: 1; height: 20px; overflow: hidden; white-space: normal; text-align: right; }
.time span { display: inline-block; white-space: nowrap; line-height: 20px; }
i { height: 6px; width: 6px; border: solid #838a96; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); flex: none; margin: 0 2px 3px auto; }
[aria-expanded=true] > i { transform: rotate(225deg); margin: 3px 2px 0 auto; }
.body { padding: 12px 14px; }
p { margin: 0; }
p + p, .row { margin-top: 4px; }
strong { font-weight: 600; }
.actions { display: flex; justify-content: space-between; margin-top: 8px; gap: 10px; flex-wrap: wrap; }
.records { font-size: 13px; user-select: text; }
.records button, .reason { margin-top: 10px; }
.row { display: flex; gap: 8px; }
.row .muted { flex: none; }
a { color: #3370ff; text-decoration: none; }
a:hover { text-decoration: underline; }
.risk { padding: 8px 14px; }
</style>
