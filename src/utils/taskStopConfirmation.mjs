const isTerminal = status => [1, 2, 3].includes(Number(status?.status));

// Confirm cancellation independently of attachment preparation or an in-flight SDK write.
// This only observes status; the existing task engine still owns writing and completion.
export const createTaskStopConfirmation = ({ getStatus, isActive, onStatus, intervalMs = 2000 }) => {
  let current = null;
  let timer = null;
  const stop = () => {
    current = null;
    clearTimeout(timer);
    timer = null;
  };
  const start = (task, status) => {
    if (!isActive(task)) return;
    stop();
    const run = { task };
    current = run;
    const ownsTask = () => current === run && isActive(task);
    const publish = value => {
      if (![0, 1, 2, 3].includes(Number(value?.status))) return;
      if (!isTerminal(task.latestStatus)) task.latestStatus = { ...task.latestStatus, ...value };
      onStatus(task.latestStatus, task);
    };
    const poll = async () => {
      if (!ownsTask() || isTerminal(task.latestStatus)) return;
      try {
        const value = await getStatus(task);
        if (!ownsTask() || isTerminal(task.latestStatus)) return;
        publish(value);
      } catch {
        // The main task engine handles request failures and paused/recoverable state.
      }
      if (ownsTask() && !isTerminal(task.latestStatus)) timer = setTimeout(poll, intervalMs);
    };
    publish(status);
    if (ownsTask() && !isTerminal(task.latestStatus)) timer = setTimeout(poll, intervalMs);
  };
  return { start, stop };
};
