// Накопительные квантили округляются вверх до шага корзины. Максимум сохраняется точно.
export function createStatistics(step = 1, limit = 1000, windowSize = 720) {
  const buckets = new Uint32Array(Math.ceil(limit / step) + 2);
  const window = new Float64Array(windowSize);
  let count = 0;
  let max = 0;
  let gaps = 0;
  const bucketFor = (value) => Math.min(buckets.length - 1, Math.ceil(value / step));

  function summarize(size, quantile, maximum, gapCount) {
    if (!size) return null;
    return { count: size, p50: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: maximum, gaps: gapCount };
  }
  return {
    push(value) {
      if (!Number.isFinite(value) || value < 0) return;
      buckets[bucketFor(value)] += 1;
      window[count % window.length] = value;
      count += 1;
      max = Math.max(max, value);
      if (value > 25) gaps += 1;
    },
    report() {
      const all = summarize(count, (fraction) => {
        const rank = Math.ceil(count * fraction);
        let seen = 0;
        for (let index = 0; index < buckets.length; index += 1) {
          seen += buckets[index];
          if (seen >= rank) return index === buckets.length - 1 ? null : index * step;
        }
        return null;
      }, max, gaps);
      const last = window.slice(0, Math.min(count, window.length)).sort();
      const rolling = summarize(last.length, (fraction) => last[Math.ceil(last.length * fraction) - 1],
        last[last.length - 1], last.reduce((total, value) => total + Number(value > 25), 0));
      return { all, rolling };
    },
    reset() {
      buckets.fill(0);
      count = max = gaps = 0;
    },
  };
}
