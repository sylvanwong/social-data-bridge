import { ref } from 'vue';
import { ElMessage } from 'element-plus';
import { bitable } from '@lark-base-open/js-sdk';
import { buildFeishuApiPath, feishuRequest } from '@/utils/request';

const TASK_API_PATH = buildFeishuApiPath('/v1/feishu/schedule/tasks');

function parseTaskList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.list)) return data.list;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

function notify(message, type = 'success') {
  ElMessage({ plain: true, message, type, duration: type === 'success' ? 3000 : 5000 });
}

export function useScheduleTaskList(props, pluginType) {
  const taskList = ref([]);
  const taskListLoading = ref(false);
  const busyIds = ref(new Set());
  const isTaskBusy = task => busyIds.value.has(task.id);
  const headers = () => ({ authorization: `Bearer ${props.api_key}` });
  let pendingRead = null;

  // 只保留最近一次列表读取期间已确认的启停和删除结果。
  const updateTaskInList = (id, task) => {
    pendingRead?.set(id, task);
    const index = taskList.value.findIndex(item => item.id === id);
    if (index < 0) return;
    if (task) taskList.value[index] = task;
    else taskList.value.splice(index, 1);
  };

  const loadTaskList = async () => {
    const changes = new Map();
    pendingRead = changes;
    taskListLoading.value = true;
    try {
      if (!props.api_key) {
        taskList.value = [];
        return;
      }
      const selection = await bitable.base.getSelection();
      const { data } = await feishuRequest({
        url: TASK_API_PATH, method: 'get', headers: headers(),
        params: { plugin_type: pluginType, base_id: selection.baseId || '' },
      });
      if (pendingRead !== changes) return;
      if (data.sta !== 0) throw new Error(data.msg || '获取定时任务失败');
      taskList.value = parseTaskList(data.data)
        .map(task => changes.has(task.id) ? changes.get(task.id) : task)
        .filter(Boolean);
    } catch (error) {
      if (pendingRead !== changes) return;
      taskList.value = [];
      notify(error.message || '获取定时任务失败', 'error');
    } finally {
      if (pendingRead === changes) {
        pendingRead = null;
        taskListLoading.value = false;
      }
    }
  };

  // 新建任务按表命名。同名时在修改共享配置之前提示，最终仍由服务端校验。
  const warnDuplicateTask = name => {
    if (!taskList.value.some(task => task.name === name.trim())) return false;
    notify('同名任务已存在，请在定时任务管理中编辑已有任务', 'warning');
    return true;
  };

  const saveScheduleTask = async (taskId, payload) => {
    const { data: res } = await feishuRequest({
      url: taskId ? `${TASK_API_PATH}/${taskId}` : TASK_API_PATH,
      method: taskId ? 'put' : 'post',
      headers: headers(), data: payload,
    });
    if (res.sta !== 0) throw new Error(res.msg || '保存定时任务失败');
    if (!taskId && res.data?.enabled === true && res.data.next_run_at === 0) {
      notify('定时任务已创建，但没有下次执行时间。请编辑任务，检查触发时间和截止日期。', 'warning');
    } else {
      notify(taskId ? '定时任务已更新' : '定时任务已创建');
    }
  };

  const toggleTaskStatus = async task => {
    if (isTaskBusy(task)) return;
    busyIds.value.add(task.id);
    try {
      const enabled = !(task.enabled ?? task.schedule?.enabled);
      const { data: res } = await feishuRequest({
        url: `${TASK_API_PATH}/${task.id}/toggle`, method: 'post', headers: headers(), data: { enabled },
      });
      if (res.sta !== 0) {
        if (res.sta === -1 && res.msg === '任务不存在') updateTaskInList(task.id, null);
        throw new Error(res.msg || '更新任务状态失败');
      }
      const patch = res.data?.task || res.data?.item || res.data;
      const updated = { ...task, enabled, ...patch };
      if (task.schedule || patch?.schedule) {
        updated.schedule = { ...task.schedule, ...patch?.schedule, enabled: updated.enabled };
      }
      updateTaskInList(task.id, updated);
      notify('任务状态已更新');
    } catch (error) {
      notify(error.message || '更新任务状态失败', 'error');
    } finally {
      busyIds.value.delete(task.id);
    }
  };

  const deleteTask = async (task, name) => {
    if (isTaskBusy(task) || !confirm(`确定删除任务「${name}」吗？`)) return;
    busyIds.value.add(task.id);
    try {
      const { data: res } = await feishuRequest({
        url: `${TASK_API_PATH}/${task.id}`, method: 'delete', headers: headers(), data: {},
      });
      if (res.sta !== 0) throw new Error(res.msg || '删除定时任务失败');
      updateTaskInList(task.id, null);
      notify('定时任务已删除');
      await loadTaskList();
    } catch (error) {
      notify(error.message || '删除定时任务失败', 'error');
    } finally {
      busyIds.value.delete(task.id);
    }
  };

  return {
    taskList, taskListLoading, loadTaskList, warnDuplicateTask, saveScheduleTask,
    isTaskBusy, toggleTaskStatus, deleteTask,
  };
}
