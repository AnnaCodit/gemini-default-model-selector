(function initializeSharedApi(globalScope) {
  "use strict";

  // 1 enables developer controls in the popup. Set to 0 before publishing.
  const DEBUG = 0;

  // 1 previews the review prompt immediately. Set to 0 before publishing.
  const REVIEW_PROMPT_DEBUG = 0;

  const MODEL_OPTIONS = Object.freeze([
    Object.freeze({
      id: "flash-lite-3.5",
      label: "3.5 Flash-Lite",
      description: "Fastest answers",
      menuPrefix: "3.5 Flash-Lite"
    }),
    Object.freeze({
      id: "hydrogen-4",
      label: "4 Hydrogen",
      description: "Everyday help",
      menuPrefix: "4 Hydrogen",
      fallbackId: "flash-3.8"
    }),
    Object.freeze({
      id: "flash-3.8",
      label: "3.8 Flash",
      description: "All-around help",
      menuPrefix: "3.8 Flash",
      fallbackId: "flash-3.7"
    }),
    Object.freeze({
      id: "flash-3.7",
      label: "3.7 Flash",
      description: "All-around help",
      menuPrefix: "3.7 Flash"
    }),
    Object.freeze({
      id: "argon-4",
      label: "4 Argon",
      description: "Advanced reasoning",
      menuPrefix: "4 Argon"
    }),
    Object.freeze({
      id: "pro-3.1",
      label: "3.1 Pro",
      description: "Advanced math and code",
      menuPrefix: "3.1 Pro"
    }),
    Object.freeze({
      id: "carbon-4",
      label: "4 Carbon",
      description: "Advanced reasoning",
      menuPrefix: "4 Carbon"
    })
  ]);

  const THINKING_LEVELS = Object.freeze(["low", "medium", "high"]);
  const STORAGE_KEYS = Object.freeze(["model", "thinkingLevel", "extendedThinking"]);
  const MODEL_CATALOG_KEY = "modelCatalog";
  const SHOW_USAGE_INDICATOR_KEY = "showUsageIndicator";
  const REVIEW_PROMPT_NEXT_AT_KEY = "reviewPromptNextAt";
  const READ_MODEL_CATALOG_MESSAGE = "GEMINI_READ_MODEL_CATALOG";
  // Gemini exposes this option without a thinking menu, including in localized UIs.
  const AUTO_MODE_ID = "8c46e95b1a07cecc";

  const DEFAULT_SETTINGS = Object.freeze({
    model: "hydrogen-4",
    thinkingLevel: "high",
    extendedThinking: true
  });

  const MODEL_IDS = new Set(MODEL_OPTIONS.map((model) => model.id));

  function isModeId(value) {
    return typeof value === "string" && /^[a-z0-9_-]{1,100}$/i.test(value);
  }

  function isModelId(value) {
    return MODEL_IDS.has(value) || value === "auto" ||
      (typeof value === "string" && value.startsWith("mode:") && isModeId(value.slice(5)));
  }

  function readModelCatalog(value) {
    if (!Array.isArray(value)) return [];
    const models = new Map();
    for (const entry of value) {
      if (!isModelId(entry?.id) || typeof entry.label !== "string") continue;
      const label = normalizeText(entry.label);
      if (!label || label.length > 120) continue;
      models.set(entry.id, {
        id: entry.id,
        label,
        modeId: isModeId(entry.modeId) ? entry.modeId : null,
        available: entry.available === true
      });
    }
    return [...models.values()];
  }

  function normalizeSettings(value) {
    const candidate = value && typeof value === "object" ? value : {};
    let model = candidate.model;
    if (["flash-3.6", "flash-3.7", "flash-3.8"].includes(model)) {
      model = "hydrogen-4";
    }

    let thinkingLevel = candidate.thinkingLevel;
    if (!THINKING_LEVELS.includes(thinkingLevel)) {
      if (typeof candidate.extendedThinking === "boolean") {
        thinkingLevel = candidate.extendedThinking ? "high" : "low";
      } else {
        thinkingLevel = DEFAULT_SETTINGS.thinkingLevel;
      }
    }

    return {
      model: isModelId(model) ? model : DEFAULT_SETTINGS.model,
      thinkingLevel,
      extendedThinking: thinkingLevel !== "low"
    };
  }

  function resolveCatalogModel(catalog, preferredModel, currentModel) {
    if (catalog.some(({ id }) => id === preferredModel)) return preferredModel;
    const active = catalog.find(({ id, available }) => available && id === currentModel);
    return active?.id ?? catalog.find(({ available }) => available)?.id ?? preferredModel;
  }

  function normalizeText(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function matchesTextPhrase(value, phrase) {
    const text = normalizeText(value);
    const normalizedPhrase = normalizeText(phrase);
    if (!text || !normalizedPhrase) {
      return false;
    }

    const escapedPhrase = normalizedPhrase
      .split(" ")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    const pattern = new RegExp(
      `(?:^|[^\\p{L}\\p{N}-])${escapedPhrase}(?=$|[^\\p{L}\\p{N}-])`,
      "iu"
    );
    return pattern.test(text);
  }

  function matchesModelText(value, model) {
    const target = typeof model === "string" ? getModel(model) : model;
    return Boolean(target && matchesTextPhrase(value, target.label));
  }

  function inferPickerState(value, catalog = []) {
    const text = normalizeText(value).replace(/^open mode picker, currently\s+/i, "")
      .toLowerCase();
    for (const labelFor of [
      (label) => label,
      (label) => label.replace(/^\d+(?:\.\d+)*\s+/, "")
    ]) {
      const matches = catalog.filter(({ label }) => labelFor(label).toLowerCase() === text);
      if (matches.length) return matches.length === 1 ? { model: matches[0].id } :
        { model: null, ambiguous: true };
    }
    const labelMatches = new Set();
    const versionMatches = new Map();
    for (const candidate of MODEL_OPTIONS) {
      if (matchesModelText(value, candidate)) {
        labelMatches.add(candidate.id);
      }
      const version = candidate.label.split(" ")[0];
      const ids = versionMatches.get(version) || [];
      ids.push(candidate.id);
      versionMatches.set(version, ids);
    }
    for (const [phrase, modelId] of [
      ["Flash-Lite", "flash-lite-3.5"],
      ["Pro", "pro-3.1"],
      ["Hydrogen", "hydrogen-4"],
      ["Argon", "argon-4"],
      ["Carbon", "carbon-4"]
    ]) {
      if (matchesTextPhrase(value, phrase)) {
        labelMatches.add(modelId);
      }
    }

    const matches = new Set(labelMatches);
    for (const [version, modelIds] of versionMatches) {
      if (!matchesTextPhrase(value, version)) {
        continue;
      }
      const disambiguatedIds = modelIds.filter((modelId) => labelMatches.has(modelId));
      for (const modelId of disambiguatedIds.length ? disambiguatedIds : modelIds) {
        matches.add(modelId);
      }
    }
    const hasExplicitFlashMatch = [...matches].some((modelId) =>
      modelId.startsWith("flash-")
    );

    if (!hasExplicitFlashMatch && matchesTextPhrase(value, "Flash")) {
      matches.add("flash-3.8");
    }

    return matches.size > 1 ? { model: null, ambiguous: true } :
      { model: matches.size === 1 ? [...matches][0] : null };
  }

  function getModel(modelId) {
    return MODEL_OPTIONS.find((model) => model.id === modelId) || null;
  }

  function resolveModelWithFallback(modelId, isAvailable) {
    const target = getModel(modelId);
    if (!target) {
      return null;
    }
    if (typeof isAvailable !== "function") {
      return target;
    }
    for (let candidate = target; candidate; candidate = getModel(candidate.fallbackId)) {
      if (isAvailable(candidate)) return candidate;
    }
    return target;
  }

  function findThinkingOptions(options) {
    if (!Array.isArray(options)) {
      return null;
    }

    const nonModelIndexes = options
      .map((option, index) => ({
        index,
        text: normalizeText(option?.text).toLocaleLowerCase("en-US")
      }))
      .filter(({ text, index }) =>
        !options[index]?.isModel &&
        !options[index]?.isSubmenu &&
        MODEL_OPTIONS.every((model) => !matchesModelText(text, model))
      )
      .map(({ index }) => index);

    const radioIndexes = nonModelIndexes.filter((index) => options[index]?.isRadio);
    if (radioIndexes.length) {
      return radioIndexes.length === 3
        ? { kind: "levels", indexes: radioIndexes }
        : null;
    }

    const groups = [];
    for (const index of nonModelIndexes) {
      if (!groups.length || options[index]?.followsSeparator) {
        groups.push([]);
      }
      groups[groups.length - 1].push(index);
    }
    const levelGroups = groups.filter((group) => group.length === 3);
    if (levelGroups.length === 1) {
      return { kind: "levels", indexes: levelGroups[0] };
    }

    return nonModelIndexes.length === 1
      ? { kind: "legacy", indexes: nonModelIndexes }
      : null;
  }

  function findThinkingOptionIndex(options, targetLevel) {
    if (!THINKING_LEVELS.includes(targetLevel)) {
      return -1;
    }
    const info = findThinkingOptions(options);
    return info
      ? info.indexes[info.kind === "legacy" ? 0 : THINKING_LEVELS.indexOf(targetLevel)]
      : -1;
  }

  function findExtendedOptionIndex(options) {
    return findThinkingOptionIndex(options, "high");
  }

  function getUsagePagePath(pathname) {
    const match = String(pathname || "").match(/^\/u\/(\d+)(?=\/|$)/);
    return match ? `/u/${match[1]}/usage` : "/usage";
  }

  function isUsagePagePath(pathname) {
    const normalized = String(pathname || "").replace(/^\/u\/\d+(?=\/|$)/, "");
    return /^\/usage(?:\/|$)/.test(normalized);
  }

  function normalizeUsagePool(pool) {
    if (!pool || typeof pool.percentageUsed !== "number" || !Number.isFinite(pool.percentageUsed)) {
      return null;
    }
    const resetsAtMs = Date.parse(pool.gxu?.windowRefreshesAt);
    if (!Number.isFinite(resetsAtMs)) {
      return null;
    }
    const clamped = Math.max(0, Math.min(1, pool.percentageUsed));
    const usedPct = Math.round(clamped * 100);
    return {
      usedPct,
      leftPct: 100 - usedPct,
      resetsAtMs
    };
  }

  function normalizeUsageInfo(usageInfo) {
    const pools = usageInfo?.pools;
    if (!Array.isArray(pools)) return null;
    const fiveHour = normalizeUsagePool(
      pools.find((pool) => pool?.poolType === "GXU_FIVE_HOURLY")
    );
    if (!fiveHour) return null;
    const weekly = normalizeUsagePool(
      pools.find((pool) => pool?.poolType === "GXU_WEEKLY")
    );
    return { fiveHour, weekly };
  }

  function parseRelayChunkEntries(raw) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      const entries = [];
      for (const line of String(raw || "").split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) entries.push(...parsed);
          else entries.push(parsed);
        } catch {
          // Ignore malformed relay chunk lines.
        }
      }
      return entries;
    }
  }

  function parseUsageHtml(html) {
    if (typeof html !== "string" || !html) {
      return null;
    }

    const chunksById = new Map();
    const scriptPattern = /<script\b[^>]*\bdata-bg3-relay-preload\b[^>]*>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = scriptPattern.exec(html))) {
      let payload;
      try {
        payload = JSON.parse(match[1]);
      } catch {
        continue;
      }
      for (const event of payload?.events || []) {
        if (event?.kind === "chunk" && typeof event.chunk === "string" && event.id) {
          chunksById.set(event.id, (chunksById.get(event.id) || "") + event.chunk);
        }
      }
    }

    for (const raw of chunksById.values()) {
      for (const item of parseRelayChunkEntries(raw)) {
        const viewer = item?.data?.viewer;
        const usage = normalizeUsageInfo(viewer?.rpcs?.getUsageInfo)
          ?? normalizeUsageInfo(viewer?.if_can_see_usage_limits?.rpcs?.getUsageInfo);
        if (usage) return usage;
      }
    }

    return null;
  }

  function formatRemainingTime(remainingMs, locale = "en") {
    const lang = String(locale || "en").trim().toLowerCase().split(/[-_]/)[0];
    const units = lang === "ru"
      ? { h: "ч", m: "м" }
      : lang === "zh"
        ? { h: "小时", m: "分" }
        : { h: "h", m: "m" };

    if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
      return `0${units.m}`;
    }
    if (remainingMs < 60_000) {
      return `<1${units.m}`;
    }

    const totalMinutes = Math.floor(remainingMs / 60_000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0) {
      return `${minutes}${units.m}`;
    }
    if (minutes === 0) {
      return `${hours}${units.h}`;
    }
    return `${hours}${units.h} ${minutes}${units.m}`;
  }

  globalScope.GeminiDefaultModelCore = Object.freeze({
    AUTO_MODE_ID,
    DEBUG,
    DEFAULT_SETTINGS,
    MODEL_CATALOG_KEY,
    REVIEW_PROMPT_DEBUG,
    REVIEW_PROMPT_NEXT_AT_KEY,
    MODEL_OPTIONS,
    READ_MODEL_CATALOG_MESSAGE,
    SHOW_USAGE_INDICATOR_KEY,
    STORAGE_KEYS,
    THINKING_LEVELS,
    findExtendedOptionIndex,
    findThinkingOptionIndex,
    findThinkingOptions,
    formatRemainingTime,
    getModel,
    getUsagePagePath,
    inferPickerState,
    isModeId,
    isUsagePagePath,
    matchesModelText,
    normalizeSettings,
    normalizeText,
    parseUsageHtml,
    readModelCatalog,
    resolveCatalogModel,
    resolveModelWithFallback
  });
})(globalThis);
