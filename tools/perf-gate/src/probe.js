(() => {
  const gate = { paints: [], loafs: [], events: [], marks: {} };
  window.__gate = gate;
  const afterPaint = (fn) =>
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => fn(performance.timeOrigin + performance.now());
      channel.port2.postMessage(0);
    });
  gate.afterPaint = afterPaint;
  const waiters = [];
  const wake = () => {
    for (const waiter of waiters.splice(0)) {
      if (!waiter()) {
        waiters.push(waiter);
      }
    }
  };
  gate.waitFor = (test, ms) =>
    new Promise((done) => {
      const timer = setTimeout(() => done(false), ms);
      const waiter = () => {
        if (!test()) {
          return false;
        }
        clearTimeout(timer);
        done(true);
        return true;
      };
      if (!waiter()) {
        waiters.push(waiter);
      }
    });
  const seen = new Set();
  const pattern = /gate-(\d+)-(\d{13})/g;
  new MutationObserver((records) => {
    const found = [];
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) {
          continue;
        }
        for (const match of (node.textContent ?? "").matchAll(pattern)) {
          const key = `${match[1]}-${match[2]}`;
          if (!seen.has(key)) {
            seen.add(key);
            found.push([Number(match[1]), Number(match[2])]);
          }
        }
      }
    }
    if (found.length > 0) {
      afterPaint((at) => {
        for (const [index, emitted] of found) {
          gate.paints.push({ index, ms: at - emitted, at });
        }
        wake();
      });
    }
  }).observe(document, { childList: true, subtree: true });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        gate.loafs.push(entry.duration);
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      gate.events.push({ name: entry.name, duration: entry.duration });
    }
  }).observe({ type: "event", durationThreshold: 16, buffered: true });
})();
