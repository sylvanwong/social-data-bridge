<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import { bitable } from '@lark-base-open/js-sdk';
import DramaOutputFetch from './DramaOutputFetch.vue';
const props = defineProps({ api_key: String, mode: { type: String, default: 'search' } });
defineEmits(['back']);
const checked = ref(false), legacyRecovery = ref(false), recoveryError = ref('');
const outputKind = computed(() => props.mode === 'search' ? 'search' : legacyRecovery.value ? 'episodes' : 'detail');
let disposed = false, readId = 0;
const checkLegacyTask = async () => {
  const id = ++readId;
  recoveryError.value = ''; legacyRecovery.value = false;
  if (props.mode === 'search') { checked.value = true; return; }
  checked.value = false;
  try {
    const task = await bitable.bridge.getData('drama_episodes_stream_task_v1');
    if (disposed || id !== readId) return;
    if (task?.taskId) {
      const { baseId } = await bitable.base.getSelection();
      if (disposed || id !== readId) return;
      legacyRecovery.value = task.baseId === baseId;
    }
    checked.value = true;
  } catch (error) {
    if (!disposed && id === readId) recoveryError.value = error?.message || '读取未完成任务失败';
  }
};
watch(() => props.mode, checkLegacyTask, { immediate: true });
onUnmounted(() => { disposed = true; readId++; });
</script>

<template>
  <DramaOutputFetch v-if="checked" :key="outputKind" :kind="outputKind" :recovery-only="legacyRecovery"
    :api_key="props.api_key" @back="$emit('back')">
    <template v-if="legacyRecovery" #input-extra>
      <p class="sub-hint">检测到旧版分集任务，将按原配置继续写入。完成后返回重新进入剧集详情。</p>
    </template>
  </DramaOutputFetch>
  <div v-else class="recovery-check" role="status">
    <p class="sub-hint">{{ recoveryError || '正在检查未完成任务…' }}</p>
    <el-button v-if="recoveryError" link type="primary" @click="checkLegacyTask">重试</el-button>
    <el-button link type="primary" @click="$emit('back')">返回</el-button>
  </div>
</template>

<style scoped>
.sub-hint { margin: 6px 0; color: #86909c; font-size: 12px; line-height: 1.6; }
.recovery-check { padding: var(--app-space-group, 16px); }
</style>
