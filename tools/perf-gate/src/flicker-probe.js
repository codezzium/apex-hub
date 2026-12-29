(() => {
  if (window.__flicker) {
    return;
  }
  const IGNORE = [
    ".log-thinking",
    ".cring",
    "[data-flicker-ignore]",
    ".toast-viewport",
    ".tooltip-positioner",
    "time",
  ];
  const ignored = (el) => IGNORE.some((selector) => el.closest(selector) !== null);
  const ownKey = (el) => {
    const cls =
      typeof el.className === "string"
        ? el.className
            .trim()
            .split(/\s+/)
            .filter((name) => name !== "" && !/^(is-|has-)/.test(name))
            .sort()
            .join(".")
        : "";
    const label = el.getAttribute("aria-label") ?? "";
    let text = "";
    if (el.tagName !== "TIME") {
      for (const node of el.childNodes) {
        if (node.nodeType === 3) {
          text += node.textContent;
        }
      }
    }
    text = text.trim().replace(/\s+/g, " ").slice(0, 40);
    const id = el.getAttribute("data-key") ?? "";
    return `${el.tagName.toLowerCase()}${cls === "" ? "" : `.${cls}`}${id === "" ? "" : `@${id}`}${label === "" ? "" : `[${label}]`}${text === "" ? "" : `"${text}"`}`;
  };
  const firstText = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = (node.textContent ?? "").trim();
      if (text !== "") {
        return text.replace(/\s+/g, " ").slice(0, 30);
      }
    }
    return "";
  };
  const shapeKey = (el) => {
    const cls = typeof el.className === "string" ? (el.className.trim().split(/\s+/)[0] ?? "") : "";
    return `${el.tagName.toLowerCase()}${cls === "" ? "" : `.${cls}`}`;
  };
  const keyOf = (el) => {
    const own = ownKey(el);
    const parts = [];
    let parent = el.parentElement;
    for (let depth = 0; depth < 4 && parent !== null && parent !== document.body; depth++) {
      parts.unshift(shapeKey(parent));
      parent = parent.parentElement;
    }
    let index = 0;
    let sibling = el.previousElementSibling;
    while (sibling !== null) {
      if (ownKey(sibling) === own) {
        index += 1;
      }
      sibling = sibling.previousElementSibling;
    }
    const item = el.closest("[data-key], li, button, a, [role]");
    const holder = item === el ? (el.parentElement?.closest("[data-key]") ?? null) : item;
    const holderKey = (box) =>
      box.getAttribute("data-key") ?? (firstText(box) || (box.closest("[data-key]")?.dataset.key ?? ""));
    const context = holder === null ? "" : `{${holderKey(holder)}}`;
    return `${parts.join(">")}>${own}${context}${index === 0 || own.includes("@") ? "" : `#${index}`}`;
  };
  const inView = (from, to, size) => Math.min(to, size) - Math.max(from, 0) >= Math.min(2, to - from);
  const inScroller = (el, rect) => {
    const clip = el.parentElement?.closest(".fv-body")?.getBoundingClientRect();
    return clip === undefined || (rect.bottom > clip.top && rect.top < clip.bottom);
  };
  const visible = (el, rect) =>
    rect.width > 0 &&
    rect.height > 0 &&
    inScroller(el, rect) &&
    inView(rect.top, rect.bottom, innerHeight) &&
    inView(rect.left, rect.right, innerWidth) &&
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true });

  const blank = (el) => {
    if (el.childElementCount > 0 || (el.textContent ?? "").trim() !== "" || el instanceof SVGSVGElement) {
      return false;
    }
    const style = getComputedStyle(el);
    return (
      (style.backgroundColor === "rgba(0, 0, 0, 0)" || style.backgroundColor === "transparent") &&
      style.backgroundImage === "none" &&
      style.boxShadow === "none" &&
      (style.borderStyle === "none" || style.borderWidth === "0px")
    );
  };

  const WAIT_SIGN = "kit-spin";
  const WAIT_SIGN_MS = 600;
  let state = null;
  let stampNext = 1;
  const loaders = new Set();
  const LOADER = '[aria-busy="true"], [role="status"], [class*="loading"]';

  const snapshot = () => {
    const frame = new Map();
    const nodes = new Map();
    const running = new Set();
    for (const animation of document.getAnimations()) {
      const target = animation.effect?.target;
      if (animation.playState === "running" && target instanceof Element) {
        running.add(target);
      }
    }
    const moving = new Map();
    const animated = (el) => {
      const known = moving.get(el);
      if (known !== undefined) {
        return known;
      }
      const value = running.has(el) || (el.parentElement !== null && animated(el.parentElement));
      moving.set(el, value);
      return value;
    };
    const wrapping = new Set();
    for (const loader of document.querySelectorAll(LOADER)) {
      let parent = loader.parentElement;
      for (let depth = 0; depth < 3 && parent !== null; depth++) {
        if (parent.childElementCount > 1) {
          break;
        }
        wrapping.add(parent);
        parent = parent.parentElement;
      }
    }
    const all = document.body.getElementsByTagName("*");
    for (let i = 0; i < all.length && i < 6000; i++) {
      const el = all[i];
      if (el instanceof SVGElement && !(el instanceof SVGSVGElement)) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      const busy = el.closest('[aria-busy="true"]') !== null;
      if (busy || wrapping.has(el) || el.closest(LOADER) !== null) {
        loaders.add(keyOf(el));
      }
      if (!visible(el, rect) || ignored(el) || (blank(el) && !busy)) {
        continue;
      }
      const key = keyOf(el);
      if (frame.has(key)) {
        continue;
      }
      const left = Math.max(0, rect.left);
      const top = Math.max(0, rect.top);
      const right = Math.min(innerWidth, rect.right);
      const bottom = Math.min(innerHeight, rect.bottom);
      frame.set(
        key,
        (running.size > 0 && animated(el)) || busy
          ? "~"
          : `${Math.round(left)},${Math.round(top)},${Math.round(right - left)},${Math.round(bottom - top)}`,
      );
      nodes.set(key, el);
    }
    return { frame, nodes };
  };

  const onAnimation = (event) => {
    if (state === null || !(event.target instanceof Element) || ignored(event.target)) {
      return;
    }
    const at = Math.round(performance.now() - state.started);
    if (event.animationName === WAIT_SIGN && at >= WAIT_SIGN_MS) {
      return;
    }
    state.animations.push({
      at,
      key: keyOf(event.target),
      name: event.animationName,
      old: event.target.__flickerStamp !== undefined && event.target.__flickerStamp < state.firstNew,
    });
  };

  const watchLayout = () => {
    const marker = document.createElement("i");
    marker.setAttribute("data-flicker-ignore", "");
    marker.style.cssText = "position:fixed;top:0;left:0;width:1px;height:0;visibility:hidden";
    document.body.append(marker);
    let changes = 0;
    let laidOut = 0;
    const mutations = new MutationObserver((records) => {
      changes += records.some((record) => record.target !== marker) ? 1 : 0;
    });
    mutations.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const sizes = new ResizeObserver(() => {
      laidOut = changes;
    });
    sizes.observe(marker);
    return {
      next: () => {
        marker.style.width = marker.style.width === "1px" ? "2px" : "1px";
      },
      current: () => laidOut === changes,
      end: () => {
        mutations.disconnect();
        sizes.disconnect();
        marker.remove();
      },
    };
  };

  const painted = new MessageChannel();
  const loop = () => {
    if (state === null || state.stopped) {
      return;
    }
    state.layout.next();
    painted.port2.postMessage(0);
    requestAnimationFrame(loop);
  };
  painted.port1.onmessage = () => {
    if (state === null || state.stopped || !state.layout.current()) {
      return;
    }
    const { frame, nodes } = snapshot();
    state.frames.push({
      at: Math.round(performance.now() - state.started),
      frame,
      busy: document.querySelector('[aria-busy="true"]') !== null,
    });
    if (state.frames.length === 1) {
      state.firstNodes = nodes;
    }
    state.lastNodes = nodes;
    for (const [key, el] of nodes) {
      state.seen.set(key, el);
    }
  };

  const start = () => {
    for (const el of document.body.getElementsByTagName("*")) {
      if (el.__flickerStamp === undefined) {
        el.__flickerStamp = stampNext++;
      }
    }
    state = {
      started: performance.now(),
      frames: [],
      animations: [],
      shifts: [],
      stopped: false,
      firstNew: stampNext,
      firstNodes: new Map(),
      lastNodes: new Map(),
      seen: new Map(),
      observer: null,
      layout: watchLayout(),
    };
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (state === null || entry.value < 0.0005) {
            continue;
          }
          state.shifts.push({
            at: Math.round(entry.startTime - state.started),
            value: Number(entry.value.toFixed(4)),
            sources: (entry.sources ?? [])
              .map((source) => (source.node instanceof Element ? keyOf(source.node) : null))
              .filter((key) => key !== null)
              .slice(0, 4),
          });
        }
      });
      observer.observe({ type: "layout-shift", buffered: false });
      state.observer = observer;
    } catch {}
    document.addEventListener("animationstart", onAnimation, true);
    requestAnimationFrame(loop);
  };

  const near = (a, b) => {
    if (a === b) {
      return true;
    }
    if (a === "absent" || b === "absent" || a === "~" || b === "~") {
      return false;
    }
    const x = a.split(",").map(Number);
    const y = b.split(",").map(Number);
    return x.every((value, index) => Math.abs(value - (y[index] ?? 0)) <= 2);
  };
  const sameMove = (states) => {
    const coords = states.map((value) => value.split(",").map(Number));
    for (let axis = 0; axis < 4; axis++) {
      let direction = 0;
      for (let i = 1; i < coords.length; i++) {
        const step = Math.sign(coords[i][axis] - coords[i - 1][axis]);
        if (step === 0) {
          continue;
        }
        if (direction !== 0 && step !== direction) {
          return false;
        }
        direction = step;
      }
    }
    return true;
  };

  const stop = () => {
    if (state === null) {
      return null;
    }
    state.stopped = true;
    document.removeEventListener("animationstart", onAnimation, true);
    state.observer?.disconnect();
    state.layout.end();
    const frames = state.frames;
    const findings = [];
    if (frames.length < 2) {
      const shifts = state.shifts;
      state = null;
      return {
        frames: frames.length,
        ms: 0,
        remounts: 0,
        shifts,
        nested: 0,
        findings: [{ kind: "broken", key: "recording", runs: `only ${frames.length} painted frames` }],
      };
    }
    const keys = new Set();
    for (const { frame } of frames) {
      for (const key of frame.keys()) {
        keys.add(key);
      }
    }
    const first = frames[0].frame;
    const last = frames[frames.length - 1].frame;
    for (const key of keys) {
      const runs = [];
      const settled = frames.some(({ frame }) => {
        const value = frame.get(key);
        return value !== undefined && value !== "~";
      });
      for (const { at, frame, busy } of frames) {
        const value = frame.get(key) ?? "absent";
        if (value === "~" && settled) {
          continue;
        }
        const top = runs[runs.length - 1];
        if (top !== undefined && near(top.value, value)) {
          top.count += 1;
          top.until = at;
          top.busy = top.busy && busy;
        } else {
          runs.push({ value, count: 1, from: at, until: at, busy });
        }
      }
      if (runs.length <= 2) {
        continue;
      }
      const startsWith = first.has(key);
      const endsWith = last.has(key);
      const shown = runs.filter((run) => run.value !== "absent");
      const from = runs.findIndex((run) => run.value !== "absent");
      const until = runs.length - 1 - [...runs].reverse().findIndex((run) => run.value !== "absent");
      const hole = runs.slice(from, until + 1).some((run) => run.value === "absent");
      const describe = runs
        .map((run) => `${run.value === "absent" ? "—" : run.value}×${run.count}`)
        .join(" → ");
      if (!startsWith && !endsWith) {
        const ms = shown.reduce((sum, run) => sum + (run.until - run.from) + 16, 0);
        const loader = loaders.has(key) || /loading|spin/.test(key.split(">").pop() ?? "");
        findings.push({ kind: loader && ms >= 500 ? "loader" : "flash", key, ms, runs: describe });
      } else if (hole) {
        const gaps = runs.slice(from, until + 1).filter((run) => run.value === "absent");
        findings.push({ kind: gaps.every((run) => run.busy) ? "loading" : "blink", key, runs: describe });
      } else if (shown.length >= 2) {
        if (!sameMove(shown.map((run) => run.value))) {
          findings.push({ kind: "bounce", key, runs: describe });
        } else if (shown.length <= 3) {
          const corners = new Set(shown.map((run) => run.value.split(",").slice(0, 2).join(",")));
          const saysAnother = />button\.pin[[>]/.test(key) && startsWith !== endsWith;
          if ((corners.size > 1 || (startsWith && endsWith)) && !saysAnother) {
            findings.push({ kind: "jump", key, runs: describe });
          }
        }
      }
    }
    const replays = [];
    for (const animation of state.animations) {
      if (first.has(animation.key) && last.has(animation.key)) {
        replays.push(animation);
      }
    }
    for (const animation of replays) {
      findings.push({
        kind: animation.old ? "replayed" : "remounted",
        key: animation.key,
        runs: `${animation.name} at ${animation.at} ms`,
      });
    }
    let remounts = 0;
    for (const [key, el] of state.lastNodes) {
      const before = state.firstNodes.get(key);
      if (before !== undefined && before !== el && first.get(key) === last.get(key)) {
        remounts += 1;
        if (remounts <= 12) {
          findings.push({ kind: "remount", key, runs: "same place, new node" });
        }
      }
    }
    const flagged = new Map();
    for (const finding of findings) {
      const el = state.seen.get(finding.key);
      if (el !== undefined) {
        flagged.set(el, finding.kind);
      }
    }
    const top = [];
    for (const finding of findings) {
      const el = state.seen.get(finding.key);
      let parent = el?.parentElement ?? null;
      let nested = false;
      while (parent !== null) {
        if (flagged.get(parent) === finding.kind) {
          nested = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (!nested) {
        top.push(finding);
      }
    }
    const shifts = state.shifts;
    const result = {
      frames: frames.length,
      ms: frames[frames.length - 1].at,
      remounts,
      shifts,
      findings: top,
      nested: findings.length - top.length,
    };
    state = null;
    return result;
  };

  const byText = (selector, text) =>
    [...document.querySelectorAll(selector)].find((el) => {
      const label = el.getAttribute("aria-label") ?? "";
      const own = (el.textContent ?? "").trim();
      return label === text || label.startsWith(text) || own === text || own.startsWith(text);
    }) ?? null;
  const click = (selector, text) => {
    const el = text === undefined ? document.querySelector(selector) : byText(selector, text);
    if (el === null) {
      throw new Error(`nothing to click: ${selector} ${text ?? ""}`);
    }
    if (el.disabled === true) {
      throw new Error(`it is disabled: ${selector} ${text ?? ""}`);
    }
    el.click();
  };

  const hoverClick = (selector, text) =>
    new Promise((resolve, reject) => {
      const el = byText(selector, text);
      if (el === null) {
        reject(new Error(`nothing to click: ${selector} ${text}`));
        return;
      }
      el.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", isPrimary: true }),
      );
      setTimeout(() => {
        el.click();
        resolve(true);
      }, 220);
    });

  const holes = () => {
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      if (
        /\{[a-zA-Z0-9_]+\}/.test(text) &&
        node.parentElement?.closest("pre, code, .chat-list, script") == null
      ) {
        found.push(text.trim());
      }
    }
    return found;
  };
  const inSight = (el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    const box = { left, top, right, bottom };
    for (let parent = el.parentElement; parent !== null; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflow !== "visible") {
        const clip = parent.getBoundingClientRect();
        box.left = Math.max(box.left, clip.left);
        box.top = Math.max(box.top, clip.top);
        box.right = Math.min(box.right, clip.right);
        box.bottom = Math.min(box.bottom, clip.bottom);
      }
    }
    return box;
  };
  const CONTROLS = "button, a, input, textarea, summary, [role=radio], [role=tab], [role=combobox]";
  const covered = () => {
    const toasts = [...document.querySelectorAll(".toast-root")].map((el) => el.getBoundingClientRect());
    return [...document.querySelectorAll(CONTROLS)]
      .filter(
        (el) =>
          el.closest(".toaster, .pin, .msg-bar, .msg-more, .ev-turn") === null &&
          el.checkVisibility({ visibilityProperty: true }),
      )
      .filter((el) => {
        const box = inSight(el);
        return (
          box.right > box.left &&
          box.bottom > box.top &&
          toasts.some(
            (toast) =>
              box.left < toast.right &&
              box.right > toast.left &&
              box.top < toast.bottom &&
              box.bottom > toast.top,
          )
        );
      })
      .map(ownKey);
  };

  const SMALLEST_TEXT = 16;
  const SMALLEST_TOUCH = 36;
  const EXEMPT =
    ".typeset a, .bubble a, [data-path], .effort-dot, .ev-line-act, :disabled, input[type='file'], [aria-hidden='true']";
  const touch = (el) => {
    const box = el.getBoundingClientRect();
    const x = Math.round((box.left + box.right) / 2);
    const y = Math.round((box.top + box.bottom) / 2);
    const owns = (left, top) => {
      const hit = document.elementFromPoint(left, top);
      return hit !== null && (el.contains(hit) || hit.closest("label")?.contains(el) === true);
    };
    const pin = el.matches(".pin") ? undefined : document.querySelector(".pin")?.getBoundingClientRect();
    const seen = inSight(el);
    if (seen.bottom - seen.top < box.height - 1 || seen.right - seen.left < box.width - 1) {
      return null;
    }
    if (!owns(x, y) || (pin !== undefined && box.top - SMALLEST_TOUCH < pin.bottom && box.bottom > pin.top)) {
      return null;
    }
    const reach = (dx, dy) => {
      let steps = 0;
      while (steps < SMALLEST_TOUCH && owns(x + dx * (steps + 1), y + dy * (steps + 1))) {
        steps += 1;
      }
      return steps;
    };
    return {
      width: Math.max(box.width, reach(-1, 0) + reach(1, 0) + 1),
      height: Math.max(box.height, reach(0, -1) + reach(0, 1) + 1),
    };
  };
  const unfit = () => {
    const found = [];
    const { scrollWidth, clientWidth } = document.documentElement;
    if (scrollWidth > clientWidth) {
      found.push(`the page is ${scrollWidth} px wide on a screen of ${clientWidth}`);
    }
    for (const el of document.querySelectorAll(CONTROLS)) {
      if (el.matches(EXEMPT) || !el.checkVisibility({ visibilityProperty: true })) {
        continue;
      }
      const text = Number.parseFloat(getComputedStyle(el).fontSize);
      if (el.matches("input:not([type='checkbox'], [type='radio']), textarea") && text < SMALLEST_TEXT) {
        found.push(`${ownKey(el)} has letters of ${text} px, so a phone zooms in`);
      }
      const size = touch(el);
      if (
        size !== null &&
        !el.matches("input, textarea") &&
        Math.min(size.width, size.height) < SMALLEST_TOUCH
      ) {
        found.push(
          `${ownKey(el)} can be touched on ${Math.round(size.width)} x ${Math.round(size.height)} px`,
        );
      }
    }
    return found;
  };

  window.__flicker = { start, stop, click, byText, hoverClick, holes, covered, unfit };
})();
