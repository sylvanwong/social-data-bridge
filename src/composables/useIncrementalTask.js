import { bitable } from '@lark-base-open/js-sdk';

const ACTIVE_INTERVAL = 2000;
const MAX_INTERVAL = 30000;
// 验收表实测 100 KiB 可保存，104 KiB 已失败，预留宿主序列化余量。
const CHECKPOINT_MAX_BYTES = 80 * 1024;
const CHECKPOINT_PART_LENGTH = 26000;
const CHECKPOINT_FIELDS = [
  ['sourceSnapshot', 'manualUrls'],
  ['appendState', 'knownRecordIds'],
  ['formData', 'keyword'],
  ['resultSnapshot', 'items'],
];
const checkpointBytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
const partKeys = ({ prefix, count }) => Array.from({ length: count }, (_, index) => `${prefix}:${index}`);
// SDK 清理不会随页面卸载或超时取消；同一存储键的其他实例也必须等待它结束。
const pendingClears = new Map();
const pendingMutations = new Map();
const submissions = new Map();
// Sandboxed hosts may deny sessionStorage. Retain outstanding receipts for this page.
const localReceipts = new Map();
// 仅在用户确认且无法读取旧指针时使用。不同 Base、不同功能和其他窗口的进度互不覆盖。
const pageCheckpoints = new Map();

const unwrapApiData = (responseData) => {
  if (responseData?.sta !== undefined) {
    if (responseData.sta !== 0) {
      throw Object.assign(new Error(responseData.msg || '请求失败'), { apiStatus: Number(responseData.sta) });
    }
    return responseData.data || {};
  }
  return responseData || {};
};

const isTaskNotFound = error => error?.apiStatus === -1 && error.message === '任务不存在';
const isSameTask = (saved, expected, allowUnboundTarget = false) => saved?.taskId === expected.taskId
  && saved.baseId === expected.baseId
  && (saved.targetTableId === expected.targetTableId || (allowUnboundTarget && !saved.targetTableId))
  && (saved.retryGeneration ?? 0) === (expected.retryGeneration ?? 0);

const sameProgress = (saved, task) => isSameTask(saved, task)
  && saved.cursor === task.cursor && saved.writtenCount === task.writtenCount;
const hasPendingWrite = task => task.pendingWrite || task.appendState?.pendingCount;

export const useIncrementalTask = ({
  storageKey, getStatus, getResults, writeBatch,
  operationTimeoutMs = 0, stallTimeoutMinutes = 10, shouldRetryStalledStatusRead,
  onProgress, onWriting, onFinish, onError, isTerminal, requestStop, lookupSubmission, resubmit,
}) => {
  const stallTimeoutMs = stallTimeoutMinutes * 60 * 1000;
  const hasFinished = isTerminal || (status => [1, 2].includes(Number(status.status)));
  let activeTask = null;
  let timer = null;
  let inFlightTask = null;
  let lifecycleVersion = 0;
  let finishingTask = null;
  let checkingOtherFinish = false;
  let pausedTask = null;
  const storedParts = new Map();
  let initialSource;
  let pageStore;
  let unavailableBase;
  const progressBridge = () => pageStore || bitable.bridge;
  const usePageStore = slot => {
    if (pageStore) return;
    storedParts.clear();
    initialSource = undefined;
    const values = new Map();
    pageStore = pageCheckpoints.get(slot.key) || {
      key: slot.key,
      getData: async key => JSON.parse(values.get(key) ?? 'null'),
      setData: async (key, value) => {
        if (value === true || Object.keys(value).length) values.set(key, JSON.stringify(value));
        else values.delete(key);
      },
    };
    pageCheckpoints.set(slot.key, pageStore);
  };

  const releasePageStore = () => {
    if (!pageStore) return;
    if (pageCheckpoints.get(pageStore.key) === pageStore) pageCheckpoints.delete(pageStore.key);
    pageStore = null;
    storedParts.clear();
    initialSource = undefined;
  };

  const setProgressData = async (key, value) => {
    if (await progressBridge().setData(key, value) === false) throw new Error('飞书未保存任务进度');
  };
  const forgetParts = parts => Promise.allSettled(parts.flatMap(partKeys)
    .map(async key => progressBridge().setData(key, {})));
  const isInitialPart = part => part.prefix.startsWith(`${storageKey}:part:`);
  const writeCheckpoint = async (key, snapshot, canPublish, canStage = () => true) => {
    let value = snapshot;
    const staged = [];
    const references = {};
    let previous = storedParts.get(key);
    let published = false;
    try {
      if (checkpointBytes(value) > CHECKPOINT_MAX_BYTES) {
        if (!previous) previous = (await progressBridge().getData(key))?.checkpointParts;
        value = { ...snapshot, checkpointParts: references };
        for (const [group, field] of CHECKPOINT_FIELDS) {
          if (checkpointBytes(value) <= CHECKPOINT_MAX_BYTES) break;
          const data = snapshot[group]?.[field];
          if (data == null) continue;
          const serialized = JSON.stringify(data);
          if (serialized.length < 256) continue;
          if (key !== storageKey && group === 'sourceSnapshot'
            && initialSource?.taskKey === key && initialSource.serialized === serialized) {
            references[group] = initialSource.part;
          } else {
            const prefix = `${key}:part:${crypto.randomUUID()}`;
            const part = { prefix, count: Math.ceil(serialized.length / CHECKPOINT_PART_LENGTH) };
            staged.push({ part, serialized });
            references[group] = part;
          }
          value[group] = { ...snapshot[group] };
          delete value[group][field];
        }
        if (checkpointBytes(value) > CHECKPOINT_MAX_BYTES) throw new Error('恢复进度过大，飞书无法保存');
        for (const { part, serialized } of staged) {
          for (const [index, partKey] of partKeys(part).entries()) {
            if (!canStage()) return false;
            const start = index * CHECKPOINT_PART_LENGTH;
            // 每块以 JSON 字符串保存，包含转义后的内容仍低于 80 KiB。
            await setProgressData(partKey, { data: serialized.slice(start, start + CHECKPOINT_PART_LENGTH) });
          }
        }
        if (!await canPublish()) return false;
      }
      // 只有所有分块都已写入，才切换恢复记录。保存响应丢失时保留可能已引用的分块。
      published = true;
      await setProgressData(key, value);
      if (key === storageKey) {
        // 手动输入在任务期间固定，后续检查点复用初始分块，只更新写入进度。
        initialSource = references.sourceSnapshot && {
          taskKey: taskProgressKey(snapshot), part: references.sourceSnapshot,
          serialized: JSON.stringify(snapshot.sourceSnapshot.manualUrls),
        };
      }
      if (value.checkpointParts) storedParts.set(key, references);
      else storedParts.delete(key);
      void forgetParts(Object.values(previous || {}).filter(part => key === storageKey || !isInitialPart(part)));
    } finally {
      if (!published) void forgetParts(staged.map(({ part }) => part));
    }
  };
  const readCheckpoint = async (value) => {
    if (!value.checkpointParts) return value;
    const snapshot = { ...value };
    delete snapshot.checkpointParts;
    for (const [group, field] of CHECKPOINT_FIELDS) {
      const part = value.checkpointParts[group];
      if (!part) continue;
      const chunks = await Promise.all(partKeys(part).map(key => progressBridge().getData(key)));
      if (chunks.some(chunk => typeof chunk?.data !== 'string')) throw new Error('恢复进度不完整，请重试');
      const serialized = chunks.map(chunk => chunk.data).join('');
      snapshot[group] = { ...value[group], [field]: JSON.parse(serialized) };
      if (group === 'sourceSnapshot' && isInitialPart(part)) {
        initialSource = { taskKey: taskProgressKey(value), part, serialized };
      }
    }
    return snapshot;
  };

  const bounded = async (operation, label, { readOnly = false, retryable = false } = {}) => {
    if (!operationTimeoutMs) return operation();
    let timeout;
    try {
      return await Promise.race([operation(), new Promise((_, reject) => {
        timeout = setTimeout(() => {
          const error = new Error(readOnly
            ? `${label}超时，请稍后恢复任务`
            : `${label}超时，请关闭当前插件后重新打开并核对写入结果，勿重复启动任务`);
          error.stopPolling = !retryable;
          error.requiresReopen = !readOnly;
          error.mutationTimedOut = !readOnly;
          reject(error);
        }, operationTimeoutMs);
      })]);
    } finally {
      clearTimeout(timeout);
    }
  };
  const assertNoPendingClear = () => {
    const error = pendingClears.get(storageKey);
    if (error) throw error;
  };
  const assertNoPendingMutation = () => {
    assertNoPendingClear();
    if (pendingMutations.get(storageKey)?.size) {
      const error = new Error('上次写入或保存尚未结束，请稍后重新进入页面，或关闭插件后重新打开');
      error.stopPolling = true;
      error.requiresReopen = true;
      error.pendingMutation = true;
      throw error;
    }
  };
  const trackMutation = async (operation) => {
    const pending = pendingMutations.get(storageKey) || new Set();
    const token = {};
    pending.add(token);
    pendingMutations.set(storageKey, pending);
    try { return await operation(); }
    finally {
      pending.delete(token);
      if (!pending.size) pendingMutations.delete(storageKey);
    }
  };
  const save = async (task, { initial = false, verifyOwner = false } = {}) => {
    assertNoPendingClear();
    const version = lifecycleVersion;
    const owner = activeTask;
    const snapshot = JSON.parse(JSON.stringify(task));
    // 逐项明细由终态查询返回，恢复写入只需要状态、计数和游标。
    if (snapshot.latestStatus) {
      delete snapshot.latestStatus.failed_items;
      delete snapshot.latestStatus.invalid_items;
      // 作者搜索的原关键词已经由表单快照保存。
      delete snapshot.latestStatus.keywords;
    }
    let saving = true;
    const persistSnapshot = async (retrying = false) => {
      if (!initial) {
        await assertTaskNotEnded(snapshot);
        if (!saving || version !== lifecycleVersion || activeTask !== owner) return;
      } else if ((verifyOwner || retrying) && (!await canPublishSubmission(snapshot) || !saving)) {
        return false;
      }
      // 只有发起新任务才发布初始快照，后续进度由任务自己保存。
      const canStage = () => saving && ((initial && verifyOwner) || (version === lifecycleVersion && activeTask === owner));
      return writeCheckpoint(initial ? storageKey : taskProgressKey(snapshot), snapshot, async () => {
        if (!initial) await assertTaskNotEnded(snapshot, true);
        if (initial && verifyOwner && !await canPublishSubmission(snapshot)) return false;
        return canStage();
      }, canStage);
    };
    try {
      return await bounded(() => trackMutation(async () => {
        try {
          return await persistSnapshot();
        } catch (error) {
          // 只补存已识别的宿主存储错误；超时或未知错误仍按原保护暂停。
          const invalidAuth = error.code === 'INVALID_API_KEY' || [400, 401, 403].includes(error.response?.status);
          if (error.message !== 'set data error, msg: set block entity error' || invalidAuth || error.stopPolling || error.requiresReopen
            || !saving || version !== lifecycleVersion || activeTask !== owner) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000));
          if (!saving || version !== lifecycleVersion || activeTask !== owner) throw error;
          assertNoPendingClear();
          return await persistSnapshot(true);
        }
      }), '保存写入进度');
    } catch (error) {
      // 保存自身已经决定是否重试，外层不能再次补存或自动重发批次。
      if (!error.stopPolling && !error.requiresReopen) {
        const saveError = new Error(`保存任务进度失败：${error.message || '未知错误'}。已暂停，已写入的数据会保留，请点击「恢复任务」继续。`, { cause: error });
        saveError.stopPolling = true;
        throw saveError;
      }
      error.stopPolling = true;
      throw error;
    } finally {
      saving = false;
    }
  };
  const clear = async task => {
    assertNoPendingClear();
    const pendingError = new Error('上次清理任务进度尚未结束，请稍后重新进入页面，或关闭插件后重新打开');
    pendingError.stopPolling = true;
    pendingError.requiresReopen = true;
    pendingError.pendingClear = true;
    pendingClears.set(storageKey, pendingError);
    try {
      await bounded(async () => {
        try {
          await assertTaskNotEnded(task);
          if (activeTask === task) {
            // 另一窗口已发出的旧进度保存可能更晚生效，完成状态必须独立保存。
            await setProgressData(taskFinishedKey(task), { finished: true });
            await writeCheckpoint(taskProgressKey(task), { finished: true });
            if (!pageStore) void releaseTaskParts(task);
          }
        } finally {
          pendingClears.delete(storageKey);
        }
      }, '清除任务进度');
    } catch (error) {
      error.stopPolling = true;
      throw error;
    }
  };
  const stop = () => {
    lifecycleVersion++;
    checkingOtherFinish = false;
    if (timer) clearTimeout(timer);
    timer = null;
    activeTask = null;
  };
  const schedule = (task, delay, retryingStatusRead = false) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => poll(task, retryingStatusRead), delay);
  };

  const checkTargetExists = task => bounded(async () => bitable.base.isTableExist(task.targetTableId), '核对原输出表', { readOnly: true });
  const taskProgressKey = task => `${storageKey}:progress:${[task.baseId || '', task.taskId, task.retryGeneration ?? 0].map(encodeURIComponent).join(':')}`;
  const taskFinishedKey = task => `${taskProgressKey(task)}:finished`;
  const wasFinished = async task => (await bounded(() => progressBridge().getData(taskFinishedKey(task)), '读取任务完成状态', { readOnly: true }))?.finished === true;
  const readProgress = async key => {
    const value = await bounded(() => progressBridge().getData(key), '读取恢复进度', { readOnly: true });
    if (value?.checkpointParts) storedParts.set(key, value.checkpointParts);
    else storedParts.delete(key);
    return value;
  };
  const releaseTaskParts = async task => {
    const key = taskProgressKey(task);
    const currentParts = storedParts.get(key);
    storedParts.delete(key);
    if (currentParts) void forgetParts(Object.values(currentParts).filter(part => !isInitialPart(part)));
    const initialParts = storedParts.get(storageKey);
    if (!initialParts) return;
    const initial = await Promise.resolve().then(() => progressBridge().getData(storageKey)).catch(() => null);
    if (initial?.checkpointParts && taskProgressKey(initial) === taskProgressKey(task)) {
      void forgetParts(Object.values(initial.checkpointParts));
      if (storedParts.get(storageKey) === initialParts) {
        storedParts.delete(storageKey);
      }
    }
    if (initialSource?.taskKey === key) initialSource = undefined;
  };
  const readSavedTask = async (isCurrent, onFinished) => {
    let initial;
    try {
      initial = await readProgress(storageKey);
    } catch (error) {
      // 标记根指针不可读，不能把进度变化、在途写入或校验失败当作存储故障。
      if (error?.requiresReopen || error?.code === 'INVALID_API_KEY') throw error;
      throw Object.assign(new Error(error?.message || '读取任务进度失败', { cause: error }), { pointerUnreadable: true, stopPolling: true });
    }
    if (!isCurrent() || !initial?.taskId) return initial;
    const key = taskProgressKey(initial);
    const progress = await readProgress(key);
    if (progress?.finished === true || await wasFinished(initial)) {
      onFinished?.(initial);
      return {};
    }
    // 首次读取旧版快照时，还没有按任务保存的进度。
    return progress?.taskId && taskProgressKey(progress) === key ? progress : initial;
  };
  const endedTaskKey = task => `${storageKey}:ended:${[task.baseId, task.targetTableId, task.taskId, task.retryGeneration ?? 0].map(encodeURIComponent).join(':')}`;
  const wasEnded = async task => !!(task.baseId && task.targetTableId
    && await bounded(() => progressBridge().getData(endedTaskKey(task)), '读取任务结束状态', { readOnly: true }) === true);
  const canPublishSubmission = async task => {
    if (await wasEnded(task) || await wasFinished(task)) return false;
    let finished;
    const saved = await readSavedTask(() => true, previous => { finished = previous; });
    const key = taskProgressKey(task);
    if (saved?.taskId) {
      if (taskProgressKey(saved) === key || !await wasEnded(saved)) return false;
      finished = saved;
    }
    if (!finished) return true;
    const previousKey = taskProgressKey(finished);
    if (previousKey === key) return false;
    // 核对结束标记期间，共用恢复入口仍可能被另一窗口更新。
    const current = await readProgress(storageKey);
    return !current?.taskId || taskProgressKey(current) === previousKey;
  };
  const assertTaskNotEnded = async (task, checkFinished = false) => {
    if (await wasEnded(task) || (checkFinished && await wasFinished(task))) {
      throw Object.assign(new Error('本次任务已在其他窗口结束，请重新进入插件'), {
        taskEnded: true, stopPolling: true, requiresReopen: true,
      });
    }
  };
  const pausedEndAction = (task, taskMissing = false, submission, allowUnboundTarget = false) => Object.assign(
    () => endPausedTask(task, taskMissing, submission, allowUnboundTarget),
    { notice: taskMissing
      ? '当前授权查不到原任务，无法确认后台是否已停止。再次点击只会结束这条恢复进度。'
      : undefined },
  );
  const addPausedEndAction = (error, task, submission) => {
    if (requestStop && task?.taskId && task.baseId && !error.endMissingTarget
      && !error.requiresReopen && !error.cause?.requiresReopen && !error.taskEnded) {
      error.endPausedTask = pausedEndAction(task, false, submission, error.unconfirmedNewTarget);
    }
  };
  const reportPaused = (error, task) => {
    pausedTask = task;
    addPausedEndAction(error, task);
    return onError?.(error, task);
  };
  const missingTargetError = (task, cause, taskMissing = false) => {
    const message = taskMissing
      ? '原输出表已删除。当前授权查不到原任务，无法确认后台是否已停止。结束只会清除恢复进度。'
      : '原输出表已删除。结束本次任务后可重新执行，未写入的结果将无法继续写入。';
    const error = new Error(message, { cause });
    error.stopPolling = true;
    error.endMissingTarget = Object.assign(() => endSavedTask(task, taskMissing), { notice: message });
    return error;
  };

  const drain = async (task) => {
    let wroteData = false;
    while (activeTask === task) {
      const response = await bounded(() => getResults(task), '读取获取结果', { readOnly: true, retryable: true });
      if (activeTask !== task) return wroteData;
      const data = unwrapApiData(response);
      if (Number(task.latestStatus?.status) === 3 && Number.isSafeInteger(data.count) && data.count >= 0) task.resultCount = data.count;
      else delete task.resultCount;
      const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.items) ? data.items : []);
      if (items.length === 0) return wroteData;
      const nextCursor = data.next_cursor || '';
      if (!nextCursor || nextCursor === task.cursor) throw new Error('结果接口未返回有效的 next_cursor');

      await assertTaskNotEnded(task, true);
      if (activeTask !== task) return wroteData;
      onWriting?.(items, task);
      let writeActive = true;
      let savedTargetTableId = task.targetTableId;
      let savingNewTarget = false;
      const assertActive = () => {
        if (!writeActive || activeTask !== task) {
          const error = new Error('写入操作已结束，请核对结果后恢复任务');
          error.stopPolling = true;
          throw error;
        }
      };
      const assertCanWrite = async () => {
        assertActive();
        await assertTaskNotEnded(task, true);
        assertActive();
      };
      try {
        await bounded(() => trackMutation(() => writeBatch(items, task, {
          assertActive, assertCanWrite,
          saveProgress: async () => {
            assertActive();
            savingNewTarget = !savedTargetTableId && !!task.targetTableId;
            await save(task);
            savedTargetTableId = task.targetTableId;
            savingNewTarget = false;
            await assertCanWrite();
          },
        })), '写入表格');
      } catch (error) {
        const cause = error?.cause?.cause ?? error?.cause ?? error;
        if (requestStop && task.targetTableId && !error?.requiresReopen &&
          (cause?.message === 'table not found error' || cause?.code === 10212998)) {
          // SDK OpenErrorCode.TableNotFoundError 也可能出现在刚建表尚未就绪时。
          const exists = await checkTargetExists(task).catch(() => undefined);
          if (activeTask !== task) return wroteData;
          if (exists === false) throw missingTargetError(task, error);
        }
        if (error?.stopPolling) {
          // 新表首次保存失败时，旧检查点仍可能是同一任务的空目标表。
          if (savingNewTarget) error.unconfirmedNewTarget = true;
          throw error;
        }
        // SDK 报错时写入结果可能未知，不能自动重发同一批数据。
        const writeError = new Error(`${error?.message || '写入表格失败'}；已暂停写入，已写入的数据会保留，请点击「恢复任务」继续。`, { cause: error });
        writeError.stopPolling = true;
        throw writeError;
      } finally {
        writeActive = false;
      }
      if (activeTask !== task) return wroteData;
      task.cursor = nextCursor;
      task.writtenCount = (task.writtenCount || 0) + items.length;
      task.lastActivityAt = Date.now();
      await save(task);
      if (activeTask !== task) return wroteData;
      wroteData = true;
      if (!data.has_more) return wroteData;
    }
    return wroteData;
  };

  const finishTask = async (task) => {
    // 已确认终态且结果排空；清理响应失败后只重试清理，不重新获取或写入。
    finishingTask = task;
    onProgress?.(task.latestStatus, task, 'clearing');
    await clear(task);
    if (activeTask !== task) return;
    finishingTask = null;
    stop();
    releasePageStore();
    await onFinish?.(task.latestStatus, task);
  };

  // A tab can resume a checkpoint while another is flushing an SDK batch.
  // Serialize publication and writes per Base and feature when Web Locks are available.
  const withWriter = (baseId, run) => {
    const locks = globalThis.navigator?.locks;
    return baseId && locks ? locks.request(storageKey + ':writer:' + baseId, run) : run();
  };
  const poll = (task, retryingStatusRead = false) => withWriter(
    task.submission && task.baseId, () => pollOwned(task, retryingStatusRead));
  const pollOwned = async (task, retryingStatusRead) => {
    if (activeTask !== task || inFlightTask === task) return;
    inFlightTask = task;
    let readingStatus = false;
    try {
      if (finishingTask === task) {
        await finishTask(task);
        return;
      }
      if (task.submission) {
        let finished;
        const saved = await readSavedTask(() => activeTask === task, value => { finished = value; });
        if (activeTask !== task) return;
        if (finished && taskProgressKey(finished) === taskProgressKey(task)) {
          stop();
          pausedTask = null;
          await onError?.(Object.assign(new Error('任务已在其他窗口结束'), { completedElsewhere: true }));
          return;
        }
        if (!sameProgress(saved, task)) {
          // 写入方在下一轮确认末页后才保存完成标记。等它释放锁，再只读复核一次。
          if (!checkingOtherFinish && saved?.taskId && taskProgressKey(saved) === taskProgressKey(task)
            && saved.latestStatus && hasFinished(saved.latestStatus) && saved.writtenCount > task.writtenCount) {
            checkingOtherFinish = true;
            schedule(task, ACTIVE_INTERVAL);
            return;
          }
          throw Object.assign(new Error('任务进度已变化，请重新查询'), { stopPolling: true, taskEnded: true });
        }
      }
      readingStatus = true;
      const status = unwrapApiData(await bounded(() => getStatus(task), '读取任务进度', { readOnly: true }));
      readingStatus = false;
      if (activeTask !== task) return;
      const changedGeneration = status.retry_generation != null && status.retry_generation !== (task.retryGeneration ?? 0);
      if (status.superseded && task.submission && !changedGeneration && (!status.task_id || status.task_id === task.taskId)) {
        // 已持有写锁。查询期间其他窗口仍可能更新进度，只标记本轮旧任务，不改共享指针。
        const saved = await readSavedTask(() => activeTask === task);
        if (activeTask !== task) return;
        assertNoPendingMutation();
        if (sameProgress(saved, task) && !hasPendingWrite(saved) && !hasPendingWrite(task)) {
          await bounded(() => trackMutation(() => setProgressData(taskFinishedKey(task), { finished: true })), '保存任务结束状态');
          if (activeTask !== task) return;
          stop();
          pausedTask = null;
          releasePageStore();
          await onError?.(Object.assign(new Error('任务已在其他窗口结束'), { completedElsewhere: true, taskEnded: true }));
          return;
        }
      }
      if (status.superseded || (changedGeneration && task.submission)) {
        throw Object.assign(new Error('任务进度已变化，请重新查询'), { stopPolling: true, taskEnded: true });
      }
      if (Number(task.latestStatus?.status) !== 3 || Number(status.status) !== 3) delete task.resultCount;
      task.latestStatus = status;
      const processed = Number(status.processed) || 0;
      const heartbeatAt = Number(status.heartbeat_at) || 0;
      const progressed = processed !== task.lastProcessed || heartbeatAt !== task.lastHeartbeatAt;
      if (progressed) {
        task.lastProcessed = processed;
        task.lastHeartbeatAt = heartbeatAt;
        task.lastActivityAt = Date.now();
        task.pollInterval = ACTIVE_INTERVAL;
      } else {
        task.pollInterval = Math.min(Math.max(task.pollInterval || ACTIVE_INTERVAL, ACTIVE_INTERVAL) * 2, MAX_INTERVAL);
      }

      onProgress?.(status, task, 'collecting');
      const wroteData = await drain(task);
      if (activeTask !== task) return;
      if (wroteData) {
        task.pollInterval = ACTIVE_INTERVAL;
        onProgress?.(status, task, 'written');
      }

      if (hasFinished(status) && !wroteData) {
        if (task.pendingWrite === true || task.pendingCommentWrite === true || task.appendState?.pendingCount > 0) {
          throw Object.assign(new Error('待核对批次与原结果不一致，本次未返回待核对的结果。可重试恢复或结束本次任务。'), { stopPolling: true });
        }
        await finishTask(task);
        return;
      }
      if (Date.now() - (task.lastActivityAt || Date.now()) >= stallTimeoutMs) {
        throw new Error(`任务超过 ${stallTimeoutMinutes} 分钟没有进度更新，请稍后重试`);
      }
      await save(task);
      schedule(task, task.pollInterval || ACTIVE_INTERVAL);
    } catch (error) {
      if (activeTask !== task) return;
      if (error.taskEnded) finishingTask = null;
      task.pollInterval = Math.min(Math.max(task.pollInterval || ACTIVE_INTERVAL, ACTIVE_INTERVAL) * 2, MAX_INTERVAL);
      const invalidAuth = error.code === 'INVALID_API_KEY' || [401, 403].includes(error.response?.status);
      const taskMissing = isTaskNotFound(error);
      if (requestStop && task.targetTableId && !invalidAuth && (taskMissing || error.checkMissingOutputTable)) {
        const exists = await checkTargetExists(task).catch(() => undefined);
        if (activeTask !== task) return;
        if (exists === false) error = missingTargetError(task, error, taskMissing);
      }
      const stalled = Date.now() - (task.lastActivityAt || Date.now()) >= stallTimeoutMs;
      const canRetryStatus = stalled && readingStatus && !retryingStatusRead && shouldRetryStalledStatusRead?.(error);
      if (error.stopPolling || invalidAuth || (stalled && !canRetryStatus)) {
        stop();
        await reportPaused(error, task);
      } else {
        try {
          await save(task);
          if (activeTask === task) schedule(task, task.pollInterval, readingStatus);
        } catch (saveError) {
          if (activeTask === task) {
            stop();
            await reportPaused(saveError, task);
          }
        }
      }
    } finally {
      if (inFlightTask === task) inFlightTask = null;
    }
  };

  // 提交成功后先保留恢复入口；页面是否仍在运行不影响这一步。
  const saveForResume = async task => {
    assertNoPendingMutation();
    const selection = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
    assertNoPendingMutation();
    if (task.baseId && task.baseId !== selection.baseId) throw new Error('请回到原多维表格后恢复任务');
    task.baseId ||= selection.baseId || '';
    return save({
      cursor: '', writtenCount: 0, lastProcessed: -1, lastHeartbeatAt: 0,
      lastActivityAt: Date.now(), pollInterval: ACTIVE_INTERVAL, ...task,
    }, { initial: true, verifyOwner: true });
  };

  const start = async (task) => {
    stop();
    const version = lifecycleVersion;
    let taskToStart;
    try {
      assertNoPendingMutation();
      const selection = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
      if (version !== lifecycleVersion) return;
      assertNoPendingMutation();
      activeTask = {
        cursor: '', writtenCount: 0, lastProcessed: -1, lastHeartbeatAt: 0,
        lastActivityAt: Date.now(), pollInterval: ACTIVE_INTERVAL, baseId: selection.baseId || '', ...task,
      };
      taskToStart = activeTask;
      finishingTask = null;
      await save(taskToStart, { initial: true });
      await poll(taskToStart);
    } catch (error) {
      if (version === lifecycleVersion) {
        stop();
        await onError?.(error, taskToStart || task);
      }
    }
  };

  // 保存创建成功的身份与页面执行分开；新实例先等待或补存，不再创建任务。
  const saveSubmission = async entry => {
    entry.saving = true;
    try {
      if (entry.previous) {
        const previous = entry.previous;
        if (!await wasFinished(previous)) {
          await checkReplacement(previous, lifecycleVersion);
          // Commit only after receiving a new task ID. Never clear the shared pointer.
          await bounded(() => trackMutation(() => setProgressData(taskFinishedKey(previous), { finished: true })), '保存任务结束状态');
        }
        entry.previous = null;
        pausedTask = null;
        if (isSameTask(finishingTask, previous)) finishingTask = null;
      }
      const saved = await saveForResume(entry.task);
      if (saved !== false) entry.release?.();
      return saved;
    } catch (error) {
      error.taskCreated = true;
      addPausedEndAction(error, entry.task, entry);
      throw error;
    } finally {
      entry.saving = false;
    }
  };
  // The pointer shared by windows cannot establish ownership on its own.
  // Only a checkpoint actually opened in this instance may be superseded.
  const checkReplacement = async (previous, version) => {
    const selection = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
    const saved = await readSavedTask(() => version === lifecycleVersion);
    assertNoPendingMutation();
    if (version !== lifecycleVersion || activeTask || inFlightTask) throw new Error('任务状态已变化，请重新查询');
    if (!saved?.taskId && !previous) return;
    if (!previous?.taskId || !previous.baseId || selection.baseId !== previous.baseId ||
        !sameProgress(saved, previous)) {
      throw new Error('任务进度已变化，请重新查询');
    }
    if (hasPendingWrite(saved) || hasPendingWrite(previous)) {
      throw new Error('上次写入结果尚未确认，请先恢复任务核对写入进度');
    }
  };

  const prepareReplacement = async (previous, version) => {
    await checkReplacement(previous, version);
    if (!previous) return;
    // Never use a cached terminal status to authorize a switch.
    const query = async () => unwrapApiData(await bounded(
      () => getStatus({ ...previous, latestStatus: undefined }), '读取任务进度', { readOnly: true }));
    let status = await query();
    await checkReplacement(previous, version);
    if (status.task_id && status.task_id !== previous.taskId) throw new Error('任务进度已变化，请重新查询');
    if (status.retry_generation != null && status.retry_generation !== (previous.retryGeneration ?? 0)) {
      throw new Error('任务进度已变化，请重新查询');
    }
    if (status.status === 0 && !status.cancel_requested && status.status_text !== 'cancel_requested') {
      status = unwrapApiData(await bounded(() => requestStop(previous), '停止任务', { readOnly: true }));
    }
    if (!hasFinished(status) && version === lifecycleVersion) status = await query();
    if (!hasFinished(status)) throw new Error('暂时无法确认任务状态');
    await checkReplacement(previous, version);
  };

  // Submission receipts belong to this tab. Never look up the account's latest task.
  const receiptStorage = () => {
    try { return globalThis.sessionStorage; } catch { return null; }
  };
  const receiptSlot = async () => {
    const { baseId } = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
    if (!baseId) throw new Error('暂时无法读取当前多维表格');
    const key = storageKey + ':submission:' + baseId;
    const storage = receiptStorage();
    return {
      key, baseId,
      read: () => JSON.parse((storage ? storage.getItem(key) : localReceipts.get(key)) || 'null'),
      write: value => {
        if (storage) return value ? storage.setItem(key, JSON.stringify(value)) : storage.removeItem(key);
        if (value) localReceipts.set(key, JSON.stringify(value));
        else localReceipts.delete(key);
      },
    };
  };
  const invalidKeyMessage = 'API Key 已失效，请重新设置';
  const unknownStart = (message = '任务启动异常，请重试') => Object.assign(new Error(message), { startUnknown: true });
  // 旧接口把入队异常与表单校验都标为 -1。仅入队异常保留启动回执。
  const queueIssue = error => error.apiStatus === -1 &&
    ['任务提交失败', '续跑任务提交失败，请重试', '续跑任务正在排队，请稍后重试'].includes(error.message);
  const readReceipt = async ({ identity, snapshot, input }) => {
    const params = input?.retry_task_id
      ? { task_id: input.retry_task_id, retry_generation: input.retry_generation, retry_request_id: input.retry_request_id }
      : identity;
    try {
      return unwrapApiData(await bounded(() => lookupSubmission(params, snapshot), '查询任务状态', { readOnly: true }));
    } catch (error) {
      throw unknownStart(error.code === 'INVALID_API_KEY' ? invalidKeyMessage : undefined);
    }
  };
  const stageRequest = async (entry, snapshot, replace, version, slot, input) => {
    const pending = slot.read();
    if (pending && !replace) throw unknownStart();
    if (version !== lifecycleVersion) throw new Error('页面已关闭');
    const previous = entry.previous;
    // 失败项重试沿用原任务。接替时关联其真实提交与轮次，不能关联本地查询编号。
    const retry = pending?.input?.retry_task_id;
    const prior = retry ? pending.snapshot.submission : pending?.identity || previous?.submission;
    if (retry && !prior) {
      // 旧任务没有创建标识，无法通过新任务的后台接替协议终止它。
      const { submission_state: state } = await readReceipt(pending);
      if (version !== lifecycleVersion || slot.read()?.identity.submission_id !== pending.identity.submission_id) throw unknownStart();
      if (state !== 'not_started') throw new Error('请先重试以恢复原任务');
    }
    const token = () => globalThis.crypto.randomUUID().replaceAll('-', '');
    const identity = {
      submission_id: token(), submission_client: prior?.submission_client || token(),
      submission_base: slot.baseId,
    };
    const params = { ...identity };
    const ancestors = prior ? [prior.submission_id, ...(pending?.ancestors || [])] : [];
    // 后台允许一个原始提交和至多 32 个未决中间提交，超限时保留现有回执。
    if (ancestors.length > 33) throw unknownStart();
    if (prior) {
      params.replaces_submission_id = ancestors.at(-1);
      if (ancestors.length > 1) params.replaces_pending_ids = ancestors.slice(0, -1);
      if (retry || pending?.params?.replaces_task_id) {
        params.replaces_task_id = retry || pending.params.replaces_task_id;
        params.replaces_generation = retry ? pending.input.retry_generation : pending.params.replaces_generation;
        const retryId = retry ? pending.input.retry_request_id : pending.params.replaces_retry_request_id;
        if (retryId) params.replaces_retry_request_id = retryId;
      } else if (previous?.submission?.submission_id === params.replaces_submission_id) {
        params.replaces_task_id = previous.taskId;
        params.replaces_generation = previous.retryGeneration || 0;
      }
    }
    // 仅在本标签页保留未确认请求的业务参数，鉴权始终由页面提供。
    const receipt = { identity, snapshot, ancestors, input, params, pageOnly: !!pageStore, previous: previous && {
      taskId: previous.taskId, baseId: previous.baseId, targetTableId: previous.targetTableId,
      cursor: previous.cursor, writtenCount: previous.writtenCount, retryGeneration: previous.retryGeneration,
      submission: previous.submission,
    } };
    // 仅用于重进后比较表单，不随任务写入飞书进度或发给后台。
    if (entry.settings != null) receipt.settings = entry.settings;
    // A rejected switch must not discard a still-unconfirmed start.
    if (pending) {
      pending.restoreOnly = true;
      receipt.fallback = pending;
    }
    slot.write(receipt);
    entry.receipt = receipt;
    entry.release = (rollback = false) => {
      if (slot.read()?.identity.submission_id === identity.submission_id) slot.write(rollback ? pending : null);
    };
    return params;
  };
  // 复制标签页会复制失败回执。同一笔拒绝在各窗口必须对应同一个下一轮编号。
  const retrySubmissionId = async id => {
    const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
    return Array.from(new Uint8Array(hash, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const resend = async (slot, receipt, isCurrent) => {
    const { input, snapshot, previous } = receipt;
    const saved = await readSavedTask(isCurrent);
    const conflict = previous ? !sameProgress(saved, previous) || hasPendingWrite(saved) : saved?.taskId && !await wasEnded(saved);
    const nextId = input.retry_task_id ? null : await retrySubmissionId(receipt.identity.submission_id);
    const { baseId } = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
    assertNoPendingMutation();
    const before = slot.read();
    if (!isCurrent() || before?.identity.submission_id !== receipt.identity.submission_id) throw unknownStart();
    if (slot.baseId !== baseId || conflict) {
      throw new Error('任务进度已变化，请重新查询');
    }
    if (!input.retry_task_id) {
      // 明确被拒的创建编号不可复用。发送前记录下一笔，响应丢失时只查询新编号。
      if (input.url) receipt.params.retry_of_submission_id = receipt.identity.submission_id;
      receipt.identity.submission_id = receipt.params.submission_id = nextId;
      slot.write(receipt);
    }
    try {
      const task = await resubmit(input.retry_task_id ? input : { ...receipt.params, ...input }, snapshot);
      if (!task.taskId) throw unknownStart();
      return { submission_state: 'accepted', task_id: task.taskId };
    } catch (error) {
      if (error.code === 'INVALID_API_KEY') {
        // 鉴权失败未登记新编号，修正密钥后仍须从原回执核对。
        if (slot.read()?.identity.submission_id === receipt.identity.submission_id) slot.write(before);
        throw unknownStart(invalidKeyMessage);
      }
      if (error.retryAfterRecharge) throw unknownStart(error.message);
      if (queueIssue(error) || (error.apiStatus !== -1 && !error.inputFailureResult)) throw unknownStart();
      return { submission_state: 'rejected', reason: error.message };
    }
  };
  const recoverSubmission = async (isCurrent, retryStart) => {
    // A normal resume must inspect the saved pointer before any host selection changes.
    if (!receiptStorage()?.length && !localReceipts.size && !pageCheckpoints.size) return;
    const slot = await receiptSlot();
    const receipt = slot.read();
    if (pageCheckpoints.has(slot.key) || receipt?.pageOnly) usePageStore(slot);
    if (!receipt) return;
    try {
      await resolveReceipt(slot, receipt, isCurrent, retryStart);
    } catch (error) {
      if (error.startUnknown) {
        error.restoreOnly = receipt.restoreOnly;
        if (receipt.restoreOnly && error.message !== invalidKeyMessage) error.message = '暂时无法读取任务进度';
        error.startSnapshot = receipt.snapshot;
        error.startSettings = receipt.settings;
      }
      throw error;
    }
  };
  const resolveReceipt = async (slot, receipt, isCurrent, retryStart) => {
    let result;
    // 仅最近的提交可重发。旧回执可以用于恢复，但不能覆盖当前重试对象。
    let latest = receipt;
    const canResubmit = latest.input && resubmit && !latest.restoreOnly;
    const stillCurrent = () => isCurrent() && slot.read()?.identity.submission_id === latest.identity.submission_id;
    while (true) {
      if (receipt.previous) pausedTask = receipt.previous;
      result = await readReceipt(receipt);
      if (!stillCurrent()) return;
      const notStarted = receipt.input?.retry_task_id
        ? result.submission_state === 'not_started' : result.submission_state === 'rejected';
      if (notStarted && canResubmit && retryStart) {
        result = await withWriter(slot.baseId, () => resend(slot, receipt, isCurrent));
        if (!stillCurrent()) return;
        if (result.submission_state === 'rejected' && receipt.fallback) throw unknownStart(result.reason);
        break;
      }
      if (receipt === latest && canResubmit && notStarted && result.retry_after_recharge === true) throw unknownStart(result.reason);
      if (result.submission_state !== 'rejected' || !receipt.fallback) {
        if (notStarted && canResubmit) throw unknownStart();
        break;
      }
      retryStart = false;
      receipt = receipt.fallback;
      // 旧版只读回执继续沿用已查询的位置。
      if (!latest.input) {
        latest = receipt;
        slot.write(receipt);
      }
    }
    const { identity, previous, snapshot } = receipt;
    if (['rejected', 'superseded', 'not_started'].includes(result.submission_state)) {
      slot.write(null);
      if (receipt.pageOnly && !previous) releasePageStore();
      pausedTask = previous || null;
      throw Object.assign(new Error(result.reason || '任务进度已变化，请重新查询'), { startRejected: true, previous: !!previous });
    }
    if (result.submission_state === 'unknown') throw unknownStart('暂未查到任务，请稍后重试或开始新任务。');
    if (result.submission_state !== 'accepted' || !result.task_id) throw unknownStart();
    if (receipt.input?.retry_task_id && result.task_id !== receipt.input.retry_task_id) throw unknownStart();
    const task = { ...snapshot, baseId: slot.baseId, taskId: result.task_id };
    if (!receipt.input?.retry_task_id) task.submission = identity;
    const saved = await readSavedTask(isCurrent);
    if (!isCurrent()) return;
    if (!isSameTask(saved, task) && !await wasFinished(task)) {
      if (await withWriter(task.baseId, () => saveSubmission({ task, previous })) === false) throw unknownStart();
    }
    if (stillCurrent()) slot.write(null);
  };
  const submit = async (createTask, onRestore, replace = false, snapshot, input, settings) => {
    const version = lifecycleVersion;
    const entry = { task: null, promise: null, settings };
    try {
      assertNoPendingMutation();
      if (submissions.has(storageKey)) throw new Error('上次提交尚未处理，请先恢复任务');
      const publish = async slot => {
        if (slot && version !== lifecycleVersion) throw new Error('页面已关闭');
        if (pageStore && pageStore.key !== slot?.key) throw new Error('请回到原多维表格后恢复任务');
        if (slot && snapshot.baseId && snapshot.baseId !== slot.baseId) throw new Error('请回到原多维表格后继续');
        if (slot && !replace) {
          let saved;
          try {
            saved = await readSavedTask(() => version === lifecycleVersion);
          } catch (error) {
            if (error.pointerUnreadable && version === lifecycleVersion) unavailableBase = slot.baseId;
            throw error;
          }
          if (saved?.taskId && saved.baseId === slot.baseId && !await wasEnded(saved)) {
            throw Object.assign(new Error('任务进度已变化，请点击「恢复任务」继续。'), { taskCreated: true });
          }
        }
        if (replace) {
          entry.previous = pausedTask;
          if (snapshot && lookupSubmission && entry.previous?.submission) await checkReplacement(entry.previous, version);
          else {
            try {
              await prepareReplacement(entry.previous, version);
            } catch (error) {
              if (!slot || !error.pointerUnreadable || unavailableBase !== slot.baseId ||
                  entry.previous || slot.read() || version !== lifecycleVersion || activeTask || inFlightTask) throw error;
              assertNoPendingMutation();
              usePageStore(slot);
              entry.isolated = true;
            }
          }
          if (version !== lifecycleVersion) throw new Error('页面已关闭');
        }
        const params = slot ? await stageRequest(entry, snapshot, replace, version, slot, input) : undefined;
        let created;
        try {
          created = await createTask(params);
          if (!created?.taskId) throw new Error('创建任务未返回任务 ID');
        } catch (error) {
          if (!entry.receipt) throw error;
          if (error.retryAfterRecharge) throw unknownStart(error.message);
          if (input && queueIssue(error)) throw unknownStart();
          if (error.code === 'INVALID_API_KEY') error = Object.assign(new Error(invalidKeyMessage), { code: error.code });
          if (error.apiStatus === -1 || error.inputFailureResult || error.code === 'INVALID_API_KEY') {
            entry.release(true);
            if (replace) error.startRejected = true;
            throw error;
          }
          throw unknownStart();
        }
        entry.task = created;
        if (entry.receipt) {
          created.baseId = entry.receipt.identity.submission_base;
          if (created.receiptAccepted) created.submission = entry.receipt.identity;
          delete created.receiptAccepted;
        }
        return saveSubmission(entry);
      };
      entry.promise = snapshot && lookupSubmission
        ? receiptSlot().then(slot => withWriter(slot.baseId, () => publish(slot)))
        : publish();
      submissions.set(storageKey, entry);
      const published = await entry.promise;
      if (submissions.get(storageKey) === entry) submissions.delete(storageKey);
      if (version !== lifecycleVersion) return;
      if (published === false) {
        const saved = await readSavedTask(() => version === lifecycleVersion);
        if (version !== lifecycleVersion) return;
        if (!saved?.taskId || taskProgressKey(saved) !== taskProgressKey(entry.task)) {
          const error = Object.assign(new Error('任务进度已变化，请点击「恢复任务」继续。'), { taskCreated: true });
          await onError?.(error);
          return;
        }
      }
      return await resume(onRestore);
    } catch (error) {
      if (!entry.task?.taskId && submissions.get(storageKey) === entry) submissions.delete(storageKey);
      if (entry.isolated && !entry.task?.taskId && !error.startUnknown) releasePageStore();
      if (version === lifecycleVersion) {
        stop();
        if (entry.task?.taskId && !error.endPausedTask && !submissions.has(storageKey)) addPausedEndAction(error, entry.task);
        if (replace && !entry.task?.taskId && !error.startUnknown) throw error;
        await onError?.(error, entry.task);
      }
    }
  };

  const resume = async (onRestore, expected, onEnded, onEmpty, retryStart = false) => {
    const version = lifecycleVersion;
    const isCurrent = () => version === lifecycleVersion && !activeTask;
    const reportEnded = async task => {
      if (!onEnded || !task.baseId || !isCurrent()) return false;
      const selection = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
      if (!isCurrent() || task.baseId !== selection.baseId) return false;
      // 读取当前表格期间，其他窗口可能已保存了新任务。
      const initial = await bounded(() => progressBridge().getData(storageKey), '读取恢复进度', { readOnly: true });
      if (isCurrent() && !submissions.has(storageKey) && initial?.taskId && taskProgressKey(initial) === taskProgressKey(task)) {
        await onEnded();
      }
      return false;
    };
    try {
      const entry = submissions.get(storageKey);
      if (expected && entry) throw new Error('任务进度已变化，请重新进入插件');
      if (entry?.ending) throw new Error('正在结束原任务，请稍后重试');
      if (entry) {
        const pending = entry.promise;
        try { await pending; }
        catch (error) {
          // 旧页面提交失败时会先移除等待项。没有新提交接替时，仍须核对本标签页的回执。
          const released = entry.receipt && !entry.task && !submissions.has(storageKey);
          if (!released && submissions.get(storageKey) !== entry) return false;
          if (entry.ending) throw new Error('正在结束原任务，请稍后重试');
          if (entry.task?.taskId) {
            if (entry.promise === pending) {
              if (error.requiresReopen && (!error.mutationTimedOut || pendingMutations.get(storageKey)?.size)) throw error;
              entry.promise = saveSubmission(entry);
            }
            await entry.promise;
          }
        }
        if (submissions.get(storageKey) === entry) submissions.delete(storageKey);
      }
      if (version !== lifecycleVersion) return false;
      assertNoPendingMutation();
      if (!expected && lookupSubmission && !entry?.task) {
        await recoverSubmission(isCurrent, retryStart);
        if (!isCurrent()) return false;
      }
      if (expected && await wasEnded(expected)) return await reportEnded(expected);
      if (version !== lifecycleVersion || activeTask) return false;
      const expectedSelection = expected ? await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true }) : null;
      if (version !== lifecycleVersion || activeTask) return false;
      let finished;
      const saved = await readSavedTask(isCurrent, task => { finished = task; });
      if (!isCurrent()) return false;
      if (expected && (submissions.has(storageKey) || !isSameTask(finished || saved, expected))) {
        throw new Error('任务进度已变化，请重新进入插件');
      }
      unavailableBase = undefined;
      const storedTask = finished || saved;
      const pendingFinish = finishingTask && (!storedTask?.taskId || taskProgressKey(storedTask) === taskProgressKey(finishingTask)) ? finishingTask : null;
      if (finished && !pendingFinish) return await reportEnded(finished);
      const taskData = pendingFinish || saved;
      if (!taskData?.taskId) {
        if (isCurrent() && !pausedTask && !expected && !submissions.has(storageKey)) onEmpty?.();
        return false;
      }
      if (!expected && await wasEnded(taskData)) return await reportEnded(taskData);
      if (version !== lifecycleVersion || activeTask) return false;
      const selection = expected ? expectedSelection : await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
      if (version !== lifecycleVersion || activeTask) return false;
      if (taskData.baseId && (expected || selection.baseId) && taskData.baseId !== selection.baseId) return false;
      assertNoPendingMutation();
      let snapshot;
      try {
        snapshot = await bounded(() => readCheckpoint(taskData), '读取恢复进度', { readOnly: true });
      } catch (error) {
        pausedTask = taskData;
        addPausedEndAction(error, taskData);
        throw error;
      }
      if (!isCurrent()) return false;
      pausedTask = null;
      const taskToResume = { ...snapshot, lastActivityAt: snapshot.lastActivityAt || Date.now(), pollInterval: snapshot.pollInterval || ACTIVE_INTERVAL };
      activeTask = taskToResume;
      finishingTask = pendingFinish ? taskToResume : null;
      await onRestore?.(taskToResume);
      if (version !== lifecycleVersion || activeTask !== taskToResume) return false;
      await poll(taskToResume);
      return true;
    } catch (error) {
      if (version !== lifecycleVersion) return false;
      if (lookupSubmission && error.pointerUnreadable && !pausedTask && !expected && !pageStore) {
        unavailableBase = (await receiptSlot()).baseId;
      }
      throw error;
    }
  };

  const endPausedTask = async (task, taskMissing, submission, allowUnboundTarget) => {
    if (!submission) return endSavedTask(task, taskMissing, false, undefined, allowUnboundTarget);
    if (submissions.get(storageKey) !== submission || submission.saving || submission.ending) {
      throw new Error('任务进度已变化，请重新进入插件');
    }
    submission.ending = true;
    try { return await endSavedTask(task, taskMissing, false, submission); }
    finally { submission.ending = false; }
  };

  const endSavedTask = async (expected, allowMissingTask, onlyMissingTarget = true, submission, allowUnboundTarget = false) => {
    const version = lifecycleVersion;
    const assertCanEndSavedTask = () => {
      assertNoPendingMutation();
      if (activeTask || submissions.get(storageKey) !== submission) throw new Error('任务进度已变化，请重新进入插件');
    };
    const readOwnedTask = async () => {
      const saved = await readSavedTask(() => version === lifecycleVersion);
      if (version !== lifecycleVersion) return null;
      assertCanEndSavedTask();
      if (saved?.taskId && !isSameTask(saved, expected, allowUnboundTarget)) {
        throw new Error('任务进度已变化，请重新进入插件');
      }
      return saved?.taskId ? saved : submission ? expected : {};
    };

    const selection = await bounded(() => bitable.base.getSelection(), '读取当前表格', { readOnly: true });
    if (version !== lifecycleVersion) return false;
    if (!expected.baseId || selection.baseId !== expected.baseId) throw new Error('请回到原多维表格后结束任务');
    const task = await readOwnedTask();
    if (!task?.taskId) return !!task;
    if (!submission && await wasEnded(task)) return version === lifecycleVersion;
    if (version !== lifecycleVersion) return false;

    const continueIfRestored = () => version === lifecycleVersion ? { restoredTask: task } : false;
    const canEnd = async () => {
      const exists = await checkTargetExists(task);
      if (version !== lifecycleVersion || exists === true) return false;
      if (exists !== false) throw new Error('无法确认原输出表已删除，请稍后重试');
      return true;
    };
    if (onlyMissingTarget && !await canEnd()) return continueIfRestored();

    const recheckBeforeEnding = async () => {
      // 原表可能在进度读取期间恢复，进度也可能在查表期间被替换。
      const saved = await readOwnedTask();
      if (!saved?.taskId) return { result: !!saved };
      if (!onlyMissingTarget) return { current: saved };
      if (!await canEnd()) return { result: continueIfRestored() };
      const current = await readOwnedTask();
      if (!current?.taskId) return { result: !!current };
      // 最后一次进度读取也可能等待宿主响应。
      if (!await canEnd()) return { result: continueIfRestored() };
      assertCanEndSavedTask();
      return { current };
    };

    let status, statusError, stopError, waitingForStop = false;
    try {
      status = unwrapApiData(await bounded(() => getStatus(task), '读取任务进度', { readOnly: true }));
    } catch (error) {
      statusError = error;
    }
    if (version !== lifecycleVersion) return false;
    if (status && !hasFinished(status)) {
      const { current, result } = await recheckBeforeEnding();
      if (version !== lifecycleVersion) return false;
      if (!current) return result;
      if (status.status !== 0 && status.status !== '0') throw new Error('暂未确认任务已结束，请稍后重试');
      // 上一次说明只清理进度，当前已能查到运行中的任务，先重新说明结束操作。
      if (allowMissingTask) {
        if (onlyMissingTarget) throw missingTargetError(task);
        throw Object.assign(new Error('原任务仍在运行，再次点击将先停止任务。'), {
          endPausedTask: pausedEndAction(expected, false, submission, allowUnboundTarget),
        });
      }
      if (status.cancel_requested || status.status_text === 'cancel_requested') {
        throw new Error('任务正在停止，请稍后再点击「结束本次任务」');
      }
      try {
        const afterStop = await bounded(() => requestStop(current), '停止任务', { readOnly: true });
        waitingForStop = !hasFinished(afterStop || {});
      } catch (error) {
        stopError = error;
      }
      if (version !== lifecycleVersion) return false;
    }

    const { current, result } = await recheckBeforeEnding();
    if (version !== lifecycleVersion) return false;
    if (!current) return result;
    if (stopError) throw stopError;
    if (statusError) {
      if (submission || !isTaskNotFound(statusError)) throw statusError;
      if (!allowMissingTask) {
        if (onlyMissingTarget) throw missingTargetError(task, statusError, true);
        const end = pausedEndAction(expected, true, submission, allowUnboundTarget);
        throw Object.assign(new Error(end.notice, { cause: statusError }), { endPausedTask: end });
      }
    }
    if (waitingForStop) throw new Error('任务正在停止，请稍后再点击「结束本次任务」');
    // 单独记录旧任务，结束操作不能清空其他窗口刚保存的恢复进度。
    const key = onlyMissingTarget ? endedTaskKey(current) : taskFinishedKey(current);
    const marker = onlyMissingTarget ? true : { finished: true };
    if (await bounded(() => trackMutation(() => progressBridge().setData(key, marker)), '保存任务结束状态') === false) {
      throw new Error('保存任务结束状态失败，请重试');
    }
    if (pageStore) releasePageStore();
    else void releaseTaskParts(current);
    if (submission) submissions.delete(storageKey);
    if (isSameTask(finishingTask, current)) finishingTask = null;
    return version === lifecycleVersion;
  };

  return { start, submit, resume, stop, saveForResume, getActiveTask: () => activeTask };
};
