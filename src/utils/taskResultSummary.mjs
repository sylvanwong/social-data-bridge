import { taskExecutionResultLabel, taskExecutionResultTone } from './taskExecutionResult.mjs';

const emptyText = {
  profile: '未获取到符合条件的作品',
  keyword: '没有搜到符合条件的作品',
  suggestions: '未获取到推荐词',
};

export function failureGroups(items = []) {
  const groups = new Map();
  for (const item of items) {
    if (!item?.url || item.writeUncertain) continue;
    const reason = item.reason || '未返回具体原因';
    if (!groups.has(reason)) groups.set(reason, []);
    groups.get(reason).push(item);
  }
  return Array.from(groups, ([reason, rows]) => ({ reason, rows }))
    .sort((a, b) => b.rows.length - a.rows.length);
}

// Only a confirmed empty fetch can produce the empty state. An SDK write count is not a fetch count.
export function summarizeTask(result, kind) {
  const { writtenCount, failed = 0, reason, scopeWarning, skippedCount, unprocessedCount } = result;
  const groups = failureGroups(result.failedItems);
  const single = groups.length === 1 && groups[0].rows.length === failed
    && groups[0].reason !== '未返回具体原因' ? groups[0].reason : '';
  const suggestions = kind === 'suggestions';
  const subject = suggestions ? '推荐词' : '作品';
  const written = Number.isFinite(writtenCount) && writtenCount > 0 ? `已写入 ${writtenCount} 条${subject}` : '';
  let status = result.status;
  if (['success', 'completed'].includes(status) && !failed && !written && result.emptyConfirmed) status = 'empty';
  if (status === 'interrupted' && failed && result.total > 0 && result.processed === result.total) {
    status = result.succeeded > 0 ? 'partial' : 'failed';
  }
  const lines = [];
  const risk = result.localOnly ? '请勿关闭或刷新页面，以免丢失数据' : '';
  if (status === 'empty') lines.push(emptyText[kind]);
  else if (status === 'paused') {
    const pending = result.pendingCount > 0 ? `，${result.pendingCount} 条待写入` : '';
    lines.push((reason || '暂时无法读取任务进度') + pending);
  } else {
    if (kind === 'profile') {
      if (failed) {
        const impact = `${failed} 位作者的作品获取失败`;
        lines.push(/超时/.test(single) ? `${failed} 位作者的作品获取超时`
          : single ? `${impact}，${single}` : impact);
      }
      if (unprocessedCount) lines.push(`${unprocessedCount} 位作者的作品尚未全部获取`);
    } else if (kind === 'keyword' && failed) {
      const prefix = result.succeeded > 0 ? `已获取 ${result.succeeded} 页，另有 ` : '';
      lines.push(`${prefix}${failed} 页请求${/超时/.test(reason) ? '超时' : '失败'}`);
    } else if (suggestions) {
      const empty = result.notes?.find(line => line.includes('个关键词无结果'));
      const failure = failed && `${failed} 个${empty ? '' : '关键词'}查询${/超时/.test(single) ? '超时' : '失败'}`;
      lines.push([empty, failure].filter(Boolean).join('，'));
      const remaining = result.stats?.find(stat => stat.label === '未执行')?.value;
      if (remaining) lines.push(`${remaining} 个关键词未查询`);
      if (!written && status === 'partial') lines.unshift('没有写入推荐词');
    }
    if (scopeWarning) {
      lines.push(scopeWarning.startsWith('积分不足')
        ? skippedCount ? `积分不足，已跳过 ${skippedCount} 位作者`
          : kind === 'keyword' ? '积分不足，本次搜索范围已缩小' : '积分不足，已缩小获取范围'
        : scopeWarning);
    }
    if (reason && !scopeWarning && (!failed || status === 'interrupted' || suggestions)
      && !(failed && kind === 'keyword' && /超时/.test(reason))
      && status !== 'stopped') lines.push(reason);
  }
  const label = status === 'empty' ? '无结果' : taskExecutionResultLabel({ status });
  const tone = taskExecutionResultTone({ status, failed });
  const details = [...new Set(lines.filter(Boolean))];
  const brief = status === 'paused' ? risk ? '写入暂停，请勿关闭或刷新页面' : '任务已暂停，可恢复任务'
    : ['interrupted', 'stopped'].includes(status) ? [label, written].filter(Boolean).join('，')
      : details.find(line => line !== '没有写入推荐词') || written || label;
  return { label, tone, written, details, risk, groups, brief };
}
