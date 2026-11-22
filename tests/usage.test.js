const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sharedSource = fs.readFileSync(path.join(__dirname, "..", "shared.js"), "utf8");
const usageSource = fs.readFileSync(path.join(__dirname, "..", "usage.js"), "utf8");

function makeUsageHtml({ fiveHourPct = 0.28, fiveHourResetIso, weeklyPct = 0.06, weeklyResetIso = "2026-11-24T05:00:00Z" }) {
  const pools = [
    {
      poolType: "GXU_FIVE_HOURLY",
      percentageUsed: fiveHourPct,
      gxu: { windowRefreshesAt: fiveHourResetIso }
    }
  ];
  if (weeklyPct !== null) {
    pools.push({
      poolType: "GXU_WEEKLY",
      percentageUsed: weeklyPct,
      gxu: { windowRefreshesAt: weeklyResetIso }
    });
  }
  const chunk = JSON.stringify([{ data: { viewer: { rpcs: { getUsageInfo: { pools } } } } }]);
  return `<!doctype html><html><script type="application/json" data-bg3-relay-preload>${JSON.stringify({
    events: [{ id: "usage:0", kind: "chunk", chunk }]
  })}</script></html>`;
}

function loadUsage(options = {}) {
  let now = options.now ?? Date.parse("2026-11-22T02:00:00Z");
  let nextTimerId = 0;
  const timers = new Map();
  const intervals = new Map();
  const observers = [];
  const resizeObservers = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const fetchCalls = [];
  const errors = [];

  class Element {
    constructor(tag, attrs = {}, text = "") {
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.text = text;
      this.children = [];
      this.parentElement = null;
      this.classes = new Set();
      this.dataset = {};
      this.hidden = false;
      this.offsetTop = 0;
      this.offsetHeight = 0;
      this.rect = { left: 400, right: 1060, top: 680, bottom: 744 };
      this.styleProps = {};
      this.style = {
        setProperty: (k, v) => { this.styleProps[k] = v; },
        getPropertyValue: (k) => this.styleProps[k] || ""
      };
      this.classList = {
        add: (...names) => names.forEach((n) => this.classes.add(n)),
        contains: (name) => this.classes.has(name)
      };
      this.listeners = new Map();
      this.shadowRoot = null;
    }
    get className() {
      return [...this.classes].join(" ");
    }
    set className(value) {
      this.classes = new Set(String(value || "").split(/\s+/).filter(Boolean));
    }
    get textContent() {
      return this.text + this.children.map((c) => c.textContent).join("");
    }
    set textContent(value) {
      this.text = String(value ?? "");
      this.children = [];
    }
    get isConnected() {
      return this === document || Boolean(this.parentElement?.isConnected);
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        node.parentElement = this;
        this.children.push(node);
      }
      return nodes[0];
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    }
    setAttribute(name, value) {
      this.attrs[name] = String(value);
      if (name === "class") this.className = value;
    }
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    }
    removeAttribute(name) {
      delete this.attrs[name];
    }
    contains(target) {
      return target === this || this.children.some((c) => c.contains?.(target));
    }
    closest(selector) {
      return this.matches(selector) ? this : this.parentElement?.closest(selector) || null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    dispatchEvent(event) {
      for (const fn of this.listeners.get(event.type) || []) {
        fn(event);
      }
    }
    attachShadow() {
      const root = new ShadowRoot(this);
      this.shadowRoot = root;
      return root;
    }
    getClientRects() {
      return this.isConnected && !this.hidden && (!this.parentElement || this.parentElement.getClientRects().length)
        ? [this.rect] : [];
    }
    getBoundingClientRect() {
      return this.rect;
    }
    matches(selector) {
      return selector.split(",").some((part) => {
        part = part.trim();
        if (!part) return false;
        const tag = part.match(/^[\w-]+/);
        if (tag && tag[0].toUpperCase() !== this.tagName) return false;
        const attrs = [...part.matchAll(/\[([\w-]+)(?:(\*=|=)"([^"]*)"(?:\s+(i))?)?\]/g)];
        for (const [, name, op, expected, insensitive] of attrs) {
          let actual = this.getAttribute(name);
          if (actual === null) return false;
          if (op) {
            let exp = expected;
            if (insensitive) { actual = actual.toLowerCase(); exp = exp.toLowerCase(); }
            if (op === "=" ? actual !== exp : !actual.includes(exp)) return false;
          }
        }
        const withoutAttrs = part.replace(/\[[^\]]*\]/g, "");
        return [...withoutAttrs.matchAll(/\.([\w-]+)/g)].every(([, cls]) => this.classes.has(cls));
      });
    }
    querySelectorAll(selector) {
      return this.children.flatMap((c) => [
        ...(c.matches(selector) ? [c] : []),
        ...c.querySelectorAll(selector)
      ]);
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  class ShadowRoot extends Element {
    constructor(host) {
      super("shadow-root");
      this.host = host;
    }
    get isConnected() {
      return this.host.isConnected;
    }
  }

  const document = new Element("document");
  document.documentElement = document;
  document.lang = options.lang ?? "ru";
  document.visibilityState = options.visibilityState ?? "visible";
  document.getClientRects = () => [{}];
  document.createElement = (tag) => new Element(tag);
  document.createElementNS = (_ns, tag) => new Element(tag);
  document.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };

  let container = null;
  let area = null;
  let editor = null;
  let sendBtn = null;

  function mountComposer(containerRect = { left: 400, right: 1060, top: 680, bottom: 744 }) {
    container = document.append(new Element("div"));
    container.classes.add("input-area-container");
    container.rect = containerRect;
    area = container.append(new Element("input-area-v2"));
    area.offsetTop = 0;
    area.offsetHeight = 64;
    editor = area.append(new Element("div", { role: "textbox", contenteditable: "true" }));
    sendBtn = area.append(new Element("button", { "aria-label": "Send message" }));
    sendBtn.classes.add("send-button");
    return { container, area, editor, sendBtn };
  }

  if (options.withComposer !== false) {
    mountComposer(options.containerRect);
  }

  class ClockDate extends Date {
    static now() { return now; }
  }

  class MockMutationObserver {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() { this.observing = true; }
    disconnect() { this.observing = false; }
  }

  class MockResizeObserver {
    constructor(cb) { this.cb = cb; resizeObservers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
  }

  const locationObj = { pathname: options.pathname ?? "/app" };
  let storageListener;
  let fetchHandler = options.fetchHandler ?? (async (url) => ({
    ok: true,
    status: 200,
    text: async () => makeUsageHtml({
      fiveHourPct: 0.28,
      fiveHourResetIso: new Date(now + (2 * 60 + 15) * 60_000).toISOString(),
      weeklyPct: 0.06
    })
  }));

  const context = vm.createContext({
    AbortController,
    chrome: {
      runtime: {},
      storage: {
        local: { get: (key, callback) => callback({ [key]: options.showUsageIndicator }) },
        onChanged: { addListener(cb) { storageListener = cb; } }
      }
    },
    document,
    location: locationObj,
    HTMLElement: Element,
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    Date: ClockDate,
    Intl,
    queueMicrotask,
    navigator: { language: options.lang ?? "ru" },
    innerWidth: options.innerWidth ?? 1536,
    getComputedStyle: (el) => ({
      display: el.hidden ? "none" : "block",
      visibility: "visible",
      opacity: "1",
      fontFamily: el === editor ? '"Google Sans Flex", sans-serif' : "serif"
    }),
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    setTimeout: (cb, ms) => {
      const id = ++nextTimerId;
      timers.set(id, { cb, due: now + ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (cb, ms) => {
      const id = ++nextTimerId;
      intervals.set(id, { cb, ms, nextDue: now + ms });
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    fetch: (url, init) => {
      fetchCalls.push({ url, init, at: now });
      return fetchHandler(url, init);
    },
    console: { debug: (...a) => errors.push(a.join(" ")), error: (...a) => errors.push(a.join(" ")) }
  });

  vm.runInContext(sharedSource, context);
  vm.runInContext(usageSource, context);

  async function flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await new Promise(setImmediate);
    }
  }

  async function advanceTime(ms) {
    const target = now + ms;
    while (true) {
      let nextDue = Infinity;
      let nextKind = null;
      let nextId = null;
      for (const [id, t] of timers) {
        if (t.due <= target && t.due < nextDue) {
          nextDue = t.due;
          nextKind = "timeout";
          nextId = id;
        }
      }
      for (const [id, iv] of intervals) {
        if (iv.nextDue <= target && iv.nextDue < nextDue) {
          nextDue = iv.nextDue;
          nextKind = "interval";
          nextId = id;
        }
      }
      if (nextKind === null) break;
      now = nextDue;
      if (nextKind === "timeout") {
        const entry = timers.get(nextId);
        timers.delete(nextId);
        entry.cb();
      } else {
        const iv = intervals.get(nextId);
        iv.nextDue = now + iv.ms;
        iv.cb();
      }
      await flushMicrotasks();
    }
    now = target;
    await flushMicrotasks();
  }

  function getHost() {
    return document.querySelector("[data-gdms-usage-indicator]");
  }
  function getPill() {
    return getHost()?.shadowRoot?.querySelector(".pill") || null;
  }

  return {
    context,
    document,
    locationObj,
    fetchCalls,
    errors,
    observers,
    get container() { return container; },
    get area() { return area; },
    get editor() { return editor; },
    get sendBtn() { return sendBtn; },
    mountComposer,
    setFetchHandler(fn) { fetchHandler = fn; },
    showUsageIndicator(value) {
      storageListener({ showUsageIndicator: { newValue: value } }, "local");
    },
    getHost,
    getPill,
    flushMicrotasks,
    advanceTime,
    dispatchDoc(type, event) {
      for (const fn of docListeners.get(type) || []) fn(event);
    },
    dispatchWin(type, event = {}) {
      for (const fn of winListeners.get(type) || []) fn(event);
    },
    triggerMutations() {
      for (const obs of observers) {
        if (obs.observing) obs.cb();
      }
    }
  };
}

test("mounts Shadow DOM pill next to composer, shows remaining % and time, and uses account prefix", async () => {
  const env = loadUsage({ pathname: "/u/1/app/abc", lang: "ru" });
  await env.flushMicrotasks();

  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.fetchCalls[0].url, "/u/1/usage");
  assert.equal(env.fetchCalls[0].init.credentials, "include");

  const host = env.getHost();
  const pill = env.getPill();
  assert.ok(host);
  assert.ok(pill);
  assert.equal(host.hidden, false);
  assert.equal(host.getAttribute("data-placement"), "right");
  assert.equal(host.style.getPropertyValue("--gdms-usage-top"), "32px");
  assert.equal(host.style.getPropertyValue("font-family"), '"Google Sans Flex", sans-serif');
  assert.equal(pill.querySelector(".pct").textContent, "72%");
  assert.equal(pill.querySelector(".time").textContent, "2ч 15м");
  assert.equal(pill.querySelector(".dot"), null);
  assert.equal(pill.querySelector(".refresh-icon"), null);
  assert.equal(pill.querySelector(".sep").textContent, "·");
  const resetClock = new Intl.DateTimeFormat("ru", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(new Date("2026-11-22T04:15:00Z"));
  assert.deepEqual(pill.title.split("\n"), [
    "Остаток лимита:",
    `5-часовой: 72% (сброс ${resetClock})`,
    "Недельный: 94%",
    "Нажмите, чтобы обновить"
  ]);
  assert.equal(env.errors.length, 0);
});

test("does not fetch or mount on /usage pages", async () => {
  for (const pathname of ["/usage", "/u/1/usage"]) {
    const env = loadUsage({ pathname });
    await env.flushMicrotasks();
    assert.equal(env.fetchCalls.length, 0, pathname);
    assert.equal(env.getHost(), null, pathname);
  }
});

test("switching the indicator off aborts refresh and stops polling until re-enabled", async () => {
  const env = loadUsage({ showUsageIndicator: false });
  await env.advanceTime(6 * 60_000);
  assert.equal(env.getHost(), null);
  assert.equal(env.fetchCalls.length, 0);

  env.showUsageIndicator(true);
  await env.flushMicrotasks();
  assert.equal(env.getHost().hidden, false);

  env.dispatchDoc("click", { isTrusted: true, target: env.sendBtn });
  let finishRefresh;
  env.setFetchHandler(() => new Promise((resolve) => { finishRefresh = resolve; }));
  env.getPill().dispatchEvent({ type: "click", stopPropagation() {} });
  const refresh = env.fetchCalls.at(-1);
  env.showUsageIndicator(false);
  assert.equal(refresh.init.signal.aborted, true);
  assert.equal(env.getHost(), null);
  finishRefresh({ ok: false });
  env.dispatchDoc("visibilitychange", {});
  await env.advanceTime(6 * 60_000);
  assert.equal(env.fetchCalls.length, 2);
  assert.equal(env.getHost(), null);
});

test("clicking the pill refreshes quota immediately and deduplicates concurrent clicks", async () => {
  let resolveSecond;
  const env = loadUsage({ pathname: "/app", lang: "en" });
  await env.flushMicrotasks();
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.getPill().querySelector(".pct").textContent, "72%");

  env.setFetchHandler(() => new Promise((resolve) => { resolveSecond = resolve; }));

  let stopped = false;
  const pill = env.getPill();
  pill.dispatchEvent({ type: "click", stopPropagation: () => { stopped = true; } });
  pill.dispatchEvent({ type: "click", stopPropagation: () => {} });

  assert.equal(stopped, true);
  assert.equal(env.fetchCalls.length, 2);
  assert.equal(pill.dataset.loading, "true");
  assert.equal(pill.getAttribute("aria-busy"), "true");

  const nowAfter = Date.parse("2026-11-22T02:00:00Z");
  resolveSecond({
    ok: true,
    status: 200,
    text: async () => makeUsageHtml({
      fiveHourPct: 0.92,
      fiveHourResetIso: new Date(nowAfter + 40 * 60_000).toISOString(),
      weeklyPct: 0.25
    })
  });
  await env.flushMicrotasks();

  assert.equal(pill.dataset.loading, undefined);
  assert.equal(pill.getAttribute("aria-busy"), null);
  assert.equal(pill.querySelector(".pct").textContent, "8%");
  assert.equal(pill.querySelector(".time").textContent, "40m");
});

test("ticks countdown locally without network requests and refreshes once after window reset", async () => {
  const start = Date.parse("2026-11-22T02:00:00Z");
  const resetIso = new Date(start + 2 * 60_000).toISOString();
  const env = loadUsage({
    now: start,
    lang: "ru",
    fetchHandler: async () => ({
      ok: true,
      status: 200,
      text: async () => makeUsageHtml({ fiveHourPct: 0.8, fiveHourResetIso: resetIso })
    })
  });
  await env.flushMicrotasks();
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.getPill().querySelector(".time").textContent, "2м");

  // 1 minute passes: 2 ticks -> local countdown updates to 1м without fetching
  await env.advanceTime(60_000);
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.getPill().querySelector(".time").textContent, "1м");

  // Cross reset boundary + 3s buffer: triggers exactly one refresh even if server still returns old reset
  await env.advanceTime(90_000);
  assert.equal(env.fetchCalls.length, 2);
  await env.advanceTime(60_000);
  assert.equal(env.fetchCalls.length, 2);
});

test("schedules delayed refresh on trusted prompt submit (Enter or Send click) but ignores Shift+Enter", async () => {
  const env = loadUsage({ pathname: "/app", lang: "ru" });
  await env.flushMicrotasks();
  assert.equal(env.fetchCalls.length, 1);

  env.dispatchDoc("keydown", { isTrusted: true, key: "Enter", shiftKey: true, target: env.editor });
  await env.advanceTime(10_000);
  assert.equal(env.fetchCalls.length, 1);

  env.dispatchDoc("keydown", { isTrusted: true, key: "Enter", shiftKey: false, target: env.editor });
  await env.advanceTime(6_000);
  assert.equal(env.fetchCalls.length, 2);
  await env.advanceTime(19_000);
  assert.equal(env.fetchCalls.length, 3);

  env.dispatchDoc("click", { isTrusted: true, target: env.sendBtn });
  await env.advanceTime(6_000);
  assert.equal(env.fetchCalls.length, 4);
});

test("switches placement to top-right on narrow viewports and remounts after SPA composer replacement", async () => {
  const env = loadUsage({ pathname: "/app", innerWidth: 1120, containerRect: { left: 100, right: 1050 } });
  await env.flushMicrotasks();
  assert.equal(env.getHost().getAttribute("data-placement"), "top-right");

  // Widen viewport
  env.context.innerWidth = 1536;
  env.dispatchWin("resize");
  assert.equal(env.getHost().getAttribute("data-placement"), "right");

  // Replace composer in SPA
  env.container.remove();
  env.mountComposer({ left: 400, right: 1060 });
  env.area.offsetTop = 12;
  env.area.offsetHeight = 100;
  env.triggerMutations();
  await env.flushMicrotasks();

  assert.equal(env.getHost().parentElement, env.container);
  assert.equal(env.getHost().style.getPropertyValue("--gdms-usage-top"), "62px");
});

test("fails silently when fetch rejects, returns 500, or returns invalid HTML", async () => {
  for (const fetchHandler of [
    async () => { throw new Error("network"); },
    async () => ({ ok: false, status: 500, text: async () => "error" }),
    async () => ({ ok: true, status: 200, text: async () => "<html>no preload</html>" })
  ]) {
    const env = loadUsage({ fetchHandler });
    await env.flushMicrotasks();
    assert.equal(env.getHost().hidden, true);
    assert.equal(env.errors.length, 0);
  }
});
