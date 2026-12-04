export const getTaskStoppingText = (task, label) => {
  const written = task?.writtenCount || 0;
  const reminder = '。请勿关闭插件，关闭会中断数据写入';
  const status = Number(task?.latestStatus?.status);
  if (![1, 2, 3].includes(status)) {
    return `正在停止获取数据，已写入 ${written} 条${label}${reminder}`;
  }
  const phase = status === 3 ? '获取数据已停止' : '获取数据已结束';
  const total = task.resultCount;
  return Number.isSafeInteger(total) && total >= 0
    ? `${phase}，剩余 ${Math.max(0, total - written)} 条待写入，已写入 ${written} 条${label}${reminder}`
    : `${phase}，正在写入剩余结果，已写入 ${written} 条${label}${reminder}`;
};
