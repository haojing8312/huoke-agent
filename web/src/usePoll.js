// 轮询一个异步函数，返回 { data, loading, error, reload }。
// 任务运行/进度这类页面用它，避免每个页面各写一份 setInterval。
import { useCallback, useEffect, useRef, useState } from 'react';

export function usePoll(fn, { interval = 0, deps = [] } = {}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const alive = useRef(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const run = useCallback(async () => {
    try {
      const d = await fnRef.current();
      if (alive.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (alive.current) setError(e);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    setLoading(true);
    run();
    let t = null;
    if (interval > 0) t = setInterval(run, interval);
    return () => {
      alive.current = false;
      if (t) clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interval, run, ...deps]);

  return { data, loading, error, reload: run };
}

export default usePoll;
