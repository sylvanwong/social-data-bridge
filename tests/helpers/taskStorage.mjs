export const taskProgressView = entries => new Proxy(entries, {
  get(target, key) {
    const initial = target[key];
    if (typeof key !== 'string' || key.includes(':') || !initial?.taskId) return initial;
    const scope = [initial.baseId || '', initial.taskId, initial.retryGeneration ?? 0].map(encodeURIComponent).join(':');
    const progressKey = `${key}:progress:${scope}`;
    const progress = target[progressKey];
    return target[`${progressKey}:finished`]?.finished === true || progress?.finished === true ? {} : progress ?? initial;
  },
});

export function createTaskStorage(key = 'test', initial) {
  const entries = { [key]: initial };
  const view = taskProgressView(entries);
  return {
    getData: async name => structuredClone(entries[name]),
    setData: async (name, value) => { entries[name] = structuredClone(value); },
    current: () => view[key],
    seed: value => { entries[key] = structuredClone(value); },
  };
}

// 同一标签页切换功能时，页面实例销毁，未决回执仍在。
export function mockTabStorage(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const items = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    get length() { return items.size; },
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  });
}
