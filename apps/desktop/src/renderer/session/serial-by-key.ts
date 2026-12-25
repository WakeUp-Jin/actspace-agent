/**
 * 同一个 key 的任务一个接一个执行：前一个有结果（成功或失败）之后才开始下一个；不同 key 互不等待。
 * 前面没有任务时同步开始，不多等一拍。
 */
export function createSerialByKey() {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(key);
    const current = previous ? previous.then(task, task) : task();
    tails.set(key, current);
    const release = () => { if (tails.get(key) === current) tails.delete(key); };
    current.then(release, release);
    return current;
  };
}
