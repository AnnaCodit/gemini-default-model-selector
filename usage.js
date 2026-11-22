(function initializeUsageIndicator() {
  "use strict";

  const core = globalThis.GeminiDefaultModelCore;
  if (!core || typeof fetch !== "function" || !document?.documentElement) {
    return;
  }

  const HOST_ATTR = "data-gdms-usage-indicator";
  const POLL_INTERVAL_MS = 5 * 60 * 1000;
  const STALE_ON_VISIBLE_MS = 2 * 60 * 1000;
  const POST_SUBMIT_FIRST_DELAY_MS = 6_000;
  const POST_SUBMIT_SECOND_DELAY_MS = 25_000;
  const RESET_RETRY_BUFFER_MS = 3_000;
  const TICK_INTERVAL_MS = 30_000;
  const MIN_RIGHT_SPACE_PX = 140;
  const EDITOR_SELECTOR = '[role="textbox"], .ql-editor, textarea';
  const SVG_NS = "http://www.w3.org/2000/svg";

  const SHADOW_CSS = `
    :host {
      position: absolute;
      left: calc(100% + 12px);
      top: var(--gdms-usage-top, 32px);
      transform: translateY(-50%);
      z-index: 5;
      pointer-events: auto;
    }
    :host([data-placement="top-right"]) {
      left: auto;
      right: 4px;
      top: -32px;
      transform: none;
    }
    :host([hidden]) {
      display: none !important;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 999px;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
      border: 1px solid var(--gem-sys-color--outline-variant, rgba(128, 128, 128, 0.28));
      background: var(--gem-sys-color--surface-container, rgba(128, 128, 128, 0.14));
      color: var(--gem-sys-color--on-surface-variant, inherit);
      transition: background-color 120ms ease, border-color 120ms ease, opacity 120ms ease;
    }
    .pill:hover {
      background: var(--gem-sys-color--surface-container-high, rgba(128, 128, 128, 0.22));
    }
    .pill:focus-visible {
      outline: 2px solid var(--gem-sys-color--primary, #8ab4f8);
      outline-offset: 2px;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      flex-shrink: 0;
      background: #34a853;
    }
    .dot[data-level="warn"] {
      background: #fbbc04;
    }
    .dot[data-level="low"] {
      background: #ea4335;
    }
    .sep {
      opacity: 0.55;
    }
    .refresh-icon {
      width: 12px;
      height: 12px;
      opacity: 0.65;
      flex-shrink: 0;
    }
    .pill:hover .refresh-icon {
      opacity: 0.95;
    }
    .pill[data-loading="true"] .refresh-icon {
      animation: gdms-spin 0.8s linear infinite;
      opacity: 0.95;
    }
    @keyframes gdms-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
  `;

  let host = null;
  let pill = null;
  let dotEl = null;
  let pctEl = null;
  let timeEl = null;
  let mountedContainer = null;
  let mountedArea = null;
  let resizeObserver = null;
  let usageState = null;
  let lastFetchedAt = 0;
  let lastAccountPath = null;
  let refreshedForResetMs = null;
  let inFlight = null;
  let mutationQueued = false;
  let submitTimers = [];

  function isVisible(element) {
    if (!(element instanceof HTMLElement)) {
      return false;
    }
    if (!element.getClientRects().length) {
      return false;
    }
    for (let node = element; node instanceof HTMLElement && node !== document; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.opacity === "0" ||
        node.getAttribute("aria-hidden") === "true"
      ) {
        return false;
      }
    }
    return true;
  }

  function findComposerAnchor() {
    const containers = Array.from(document.querySelectorAll(".input-area-container")).filter(isVisible);
    for (const container of containers) {
      const area = Array.from(container.querySelectorAll("input-area-v2")).find(isVisible);
      const hasEditor = Array.from(container.querySelectorAll(EDITOR_SELECTOR)).some(isVisible);
      if (area || hasEditor) {
        return { container, area: area || container };
      }
    }
    return null;
  }

  function getLocale() {
    return document.documentElement.lang || globalThis.navigator?.language || "en";
  }

  function formatResetClock(epochMs, locale) {
    try {
      return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(
        new Date(epochMs)
      );
    } catch {
      return new Date(epochMs).toISOString().slice(11, 16);
    }
  }

  function formatTooltip(fiveHour, weekly, nowMs, locale) {
    const lang = String(locale || "en").trim().toLowerCase().split(/[-_]/)[0];
    const remainingStr = core.formatRemainingTime(Math.max(0, fiveHour.resetsAtMs - nowMs), locale);
    const resetClock = formatResetClock(fiveHour.resetsAtMs, locale);

    if (lang === "ru") {
      const lines = [
        `5-часовой лимит: осталось ${fiveHour.leftPct}% (сброс в ${resetClock}, через ${remainingStr})`
      ];
      if (weekly) {
        lines.push(`Недельный лимит: осталось ${weekly.leftPct}%`);
      }
      lines.push("Нажмите, чтобы обновить");
      return lines.join("\n");
    }
    if (lang === "es") {
      const lines = [
        `Límite de 5 h: queda ${fiveHour.leftPct}% (se reinicia a las ${resetClock}, en ${remainingStr})`
      ];
      if (weekly) {
        lines.push(`Límite semanal: queda ${weekly.leftPct}%`);
      }
      lines.push("Haz clic para actualizar");
      return lines.join("\n");
    }
    if (lang === "pt") {
      const lines = [
        `Limite de 5h: resta ${fiveHour.leftPct}% (reinicia às ${resetClock}, em ${remainingStr})`
      ];
      if (weekly) {
        lines.push(`Limite semanal: resta ${weekly.leftPct}%`);
      }
      lines.push("Clique para atualizar");
      return lines.join("\n");
    }
    if (lang === "zh") {
      const lines = [
        `5小时额度：剩余 ${fiveHour.leftPct}%（将于 ${resetClock} 重置，还有 ${remainingStr}）`
      ];
      if (weekly) {
        lines.push(`每周额度：剩余 ${weekly.leftPct}%`);
      }
      lines.push("点击刷新");
      return lines.join("\n");
    }

    const lines = [
      `5-hour limit: ${fiveHour.leftPct}% left (resets at ${resetClock}, in ${remainingStr})`
    ];
    if (weekly) {
      lines.push(`Weekly limit: ${weekly.leftPct}% left`);
    }
    lines.push("Click to refresh");
    return lines.join("\n");
  }

  function ensureHostUi() {
    if (host) {
      return;
    }

    host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "true");
    host.hidden = true;

    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = SHADOW_CSS;

    pill = document.createElement("button");
    pill.type = "button";
    pill.className = "pill";

    dotEl = document.createElement("span");
    dotEl.className = "dot";
    dotEl.setAttribute("aria-hidden", "true");

    pctEl = document.createElement("span");
    pctEl.className = "pct";

    const sepEl = document.createElement("span");
    sepEl.className = "sep";
    sepEl.setAttribute("aria-hidden", "true");
    sepEl.textContent = "·";

    timeEl = document.createElement("span");
    timeEl.className = "time";

    let svg = null;
    if (typeof document.createElementNS === "function") {
      svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", "refresh-icon");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("fill", "none");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", "M13.5 8a5.5 5.5 0 1 1-1.4-3.66M13.5 2.5v2.75h-2.75");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.5");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.append(path);
    }

    pill.append(dotEl, pctEl, sepEl, timeEl);
    if (svg) {
      pill.append(svg);
    }
    pill.addEventListener("click", (event) => {
      event.stopPropagation();
      refreshUsage({ manual: true });
    });

    shadow.append(style, pill);
  }

  function updateLayout() {
    if (!host || !mountedContainer || !mountedContainer.isConnected) {
      return;
    }

    const area = mountedArea && mountedArea.isConnected ? mountedArea : mountedContainer;
    const areaHeight = Number(area?.offsetHeight);
    const areaTop = Number(area?.offsetTop);
    const topPx = area && area !== mountedContainer && Number.isFinite(areaHeight) && areaHeight > 0
      ? (Number.isFinite(areaTop) ? areaTop : 0) + areaHeight / 2
      : 32;
    host.style?.setProperty?.("--gdms-usage-top", `${Math.round(topPx)}px`);

    const rect = typeof mountedContainer.getBoundingClientRect === "function"
      ? mountedContainer.getBoundingClientRect()
      : null;
    const rightGap = rect && Number.isFinite(rect.right) && Number.isFinite(globalThis.innerWidth)
      ? globalThis.innerWidth - rect.right
      : MIN_RIGHT_SPACE_PX;
    host.setAttribute("data-placement", rightGap < MIN_RIGHT_SPACE_PX ? "top-right" : "right");
  }

  function observeArea(area) {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (typeof ResizeObserver === "function" && area) {
      resizeObserver = new ResizeObserver(() => updateLayout());
      resizeObserver.observe(area);
    }
  }

  function render() {
    if (!host || !pill) {
      return;
    }
    if (core.isUsagePagePath(location.pathname) || !usageState?.fiveHour) {
      host.hidden = true;
      return;
    }

    const nowMs = Date.now();
    const { fiveHour, weekly } = usageState;
    const locale = getLocale();
    const remainingMs = Math.max(0, fiveHour.resetsAtMs - nowMs);
    const level = fiveHour.leftPct > 30 ? "ok" : fiveHour.leftPct > 10 ? "warn" : "low";
    const tooltip = formatTooltip(fiveHour, weekly, nowMs, locale);

    dotEl.dataset.level = level;
    pctEl.textContent = `${fiveHour.leftPct}%`;
    timeEl.textContent = core.formatRemainingTime(remainingMs, locale);
    pill.title = tooltip;
    pill.setAttribute("aria-label", tooltip.replace(/\n/g, ". "));
    host.hidden = false;
    updateLayout();
  }

  function setLoading(loading) {
    if (!pill) return;
    if (loading) {
      pill.dataset.loading = "true";
      pill.setAttribute("aria-busy", "true");
    } else {
      delete pill.dataset.loading;
      pill.removeAttribute("aria-busy");
    }
  }

  async function fetchUsage(targetPath) {
    const response = await fetch(targetPath, {
      credentials: "include",
      cache: "no-store"
    });
    if (!response?.ok) {
      return null;
    }
    const html = await response.text();
    return core.parseUsageHtml(html);
  }

  function refreshUsage() {
    if (core.isUsagePagePath(location.pathname)) {
      return Promise.resolve(null);
    }
    if (inFlight) {
      return inFlight;
    }

    const targetPath = core.getUsagePagePath(location.pathname);
    ensureHostUi();
    setLoading(true);

    inFlight = (async () => {
      try {
        const data = await fetchUsage(targetPath);
        if (!data?.fiveHour) {
          return null;
        }
        const nowMs = Date.now();
        usageState = data;
        lastFetchedAt = nowMs;
        lastAccountPath = targetPath;
        if (data.fiveHour.resetsAtMs > nowMs) {
          refreshedForResetMs = null;
        }
        syncMountAndAccount({ skipFetch: true });
        render();
        return data;
      } catch {
        return null;
      } finally {
        setLoading(false);
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function clearSubmitTimers() {
    for (const timerId of submitTimers) {
      clearTimeout(timerId);
    }
    submitTimers = [];
  }

  function schedulePostSubmitRefresh() {
    if (core.isUsagePagePath(location.pathname)) {
      return;
    }
    clearSubmitTimers();
    for (const delayMs of [POST_SUBMIT_FIRST_DELAY_MS, POST_SUBMIT_SECOND_DELAY_MS]) {
      submitTimers.push(setTimeout(() => {
        if (document.visibilityState !== "hidden") {
          refreshUsage();
        }
      }, delayMs));
    }
  }

  function isSendButton(button) {
    if (!button) return false;
    if (button.classList?.contains("send-button")) return true;
    const aria = (button.getAttribute("aria-label") || "").toLowerCase();
    if (aria.includes("send") || aria.includes("отправ")) return true;
    for (const icon of button.querySelectorAll?.("mat-icon") || []) {
      const iconName = (
        icon.getAttribute("data-mat-icon-name") ||
        icon.getAttribute("fonticon") ||
        icon.textContent ||
        ""
      ).toLowerCase();
      if (iconName.includes("send")) return true;
    }
    return false;
  }

  function syncMountAndAccount({ skipFetch = false } = {}) {
    if (core.isUsagePagePath(location.pathname)) {
      if (host) host.hidden = true;
      return;
    }

    const currentAccountPath = core.getUsagePagePath(location.pathname);
    const accountChanged = lastAccountPath !== null && lastAccountPath !== currentAccountPath;
    if (accountChanged) {
      usageState = null;
      lastFetchedAt = 0;
      refreshedForResetMs = null;
      if (host) host.hidden = true;
    }

    const anchor = findComposerAnchor();
    if (!anchor) {
      return;
    }

    ensureHostUi();
    const needsMount = host.parentElement !== anchor.container || !host.isConnected;
    const areaChanged = mountedArea !== anchor.area;

    if (needsMount) {
      for (const stale of anchor.container.querySelectorAll(`[${HOST_ATTR}]`)) {
        if (stale !== host) stale.remove();
      }
      mountedContainer = anchor.container;
      mountedArea = anchor.area;
      anchor.container.append(host);
      observeArea(anchor.area);
    } else if (areaChanged) {
      mountedArea = anchor.area;
      observeArea(anchor.area);
    }

    updateLayout();
    if (usageState?.fiveHour) {
      render();
    }

    if (!skipFetch && (lastFetchedAt === 0 || accountChanged)) {
      refreshUsage();
    }
  }

  function checkPeriodicOrResetRefresh() {
    if (core.isUsagePagePath(location.pathname) || document.visibilityState === "hidden") {
      return;
    }
    if (!findComposerAnchor()) {
      return;
    }

    const nowMs = Date.now();
    if (usageState?.fiveHour) {
      render();
      if (
        nowMs >= usageState.fiveHour.resetsAtMs + RESET_RETRY_BUFFER_MS &&
        refreshedForResetMs !== usageState.fiveHour.resetsAtMs
      ) {
        refreshedForResetMs = usageState.fiveHour.resetsAtMs;
        refreshUsage();
        return;
      }
    }

    if (lastFetchedAt === 0 || nowMs - lastFetchedAt >= POLL_INTERVAL_MS) {
      refreshUsage();
    }
  }

  document.addEventListener("keydown", (event) => {
    if (
      !event?.isTrusted ||
      event.key !== "Enter" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.isComposing
    ) {
      return;
    }
    const anchor = findComposerAnchor();
    if (!anchor || (host && host.contains(event.target))) {
      return;
    }
    const editor = Array.from(anchor.container.querySelectorAll(EDITOR_SELECTOR)).find((node) =>
      node === event.target || node.contains?.(event.target)
    );
    if (editor) {
      schedulePostSubmitRefresh();
    }
  }, true);

  document.addEventListener("click", (event) => {
    if (!event?.isTrusted) return;
    if (host && (event.target === host || host.contains(event.target))) {
      return;
    }
    const anchor = findComposerAnchor();
    if (!anchor) return;
    const button = event.target?.closest?.("button");
    if (button && anchor.container.contains(button) && isSendButton(button)) {
      schedulePostSubmitRefresh();
    }
  }, true);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" || core.isUsagePagePath(location.pathname)) {
      return;
    }
    syncMountAndAccount({ skipFetch: true });
    const nowMs = Date.now();
    const pastReset = Boolean(
      usageState?.fiveHour &&
      nowMs >= usageState.fiveHour.resetsAtMs + RESET_RETRY_BUFFER_MS &&
      refreshedForResetMs !== usageState.fiveHour.resetsAtMs
    );
    if (pastReset) {
      refreshedForResetMs = usageState.fiveHour.resetsAtMs;
      refreshUsage();
      return;
    }
    if (lastFetchedAt === 0 || nowMs - lastFetchedAt >= STALE_ON_VISIBLE_MS) {
      refreshUsage();
    }
  });

  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("resize", updateLayout);
  }

  const observer = new MutationObserver(() => {
    if (mutationQueued) return;
    mutationQueued = true;
    queueMicrotask(() => {
      mutationQueued = false;
      syncMountAndAccount();
    });
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(checkPeriodicOrResetRefresh, TICK_INTERVAL_MS);
  syncMountAndAccount();
})();
