const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(
  path.join(__dirname, "..", "shared.js"),
  "utf8"
);
const context = vm.createContext({});
vm.runInContext(source, context);
const core = context.GeminiDefaultModelCore;

test("normalizes valid settings with thinkingLevel", () => {
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "pro-3.1", thinkingLevel: "medium" }) },
    { model: "pro-3.1", thinkingLevel: "medium", extendedThinking: true }
  );
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "pro-3.1", thinkingLevel: "low" }) },
    { model: "pro-3.1", thinkingLevel: "low", extendedThinking: false }
  );
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "argon-4", thinkingLevel: "medium" }) },
    { model: "argon-4", thinkingLevel: "medium", extendedThinking: true }
  );
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "carbon-4", thinkingLevel: "high" }) },
    { model: "carbon-4", thinkingLevel: "high", extendedThinking: true }
  );
});

test("migrates legacy extendedThinking boolean to thinkingLevel", () => {
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "flash-3.8", extendedThinking: false }) },
    { model: "hydrogen-4", thinkingLevel: "low", extendedThinking: false }
  );
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "flash-3.8", extendedThinking: true }) },
    { model: "hydrogen-4", thinkingLevel: "high", extendedThinking: true }
  );
});

test("falls back to defaults for invalid settings", () => {
  assert.deepEqual(
    { ...core.normalizeSettings({ model: "unknown", thinkingLevel: "invalid" }) },
    { ...core.DEFAULT_SETTINGS }
  );
});

test("infers every Gemini model from picker text", () => {
  assert.equal(
    core.inferPickerState("Open mode picker, currently Flash-Lite").model,
    "flash-lite-3.5"
  );
  assert.equal(
    core.inferPickerState("Open mode picker, currently 3.8 Flash Extended")
      .model,
    "flash-3.8"
  );
  assert.equal(
    core.inferPickerState("Open mode picker, currently 3.7 Flash Extended")
      .model,
    "flash-3.7"
  );
  assert.equal(
    core.inferPickerState("Open mode picker, currently Pro").model,
    "pro-3.1"
  );
  assert.equal(
    core.inferPickerState("Open mode picker, currently 4 Argon").model,
    "argon-4"
  );
  assert.equal(core.inferPickerState("Argon").model, "argon-4");
  assert.equal(core.inferPickerState("Carbon").model, "carbon-4");
  assert.equal(core.inferPickerState("Argon 4").model, "argon-4");
  assert.equal(core.inferPickerState("Carbon 4").model, "carbon-4");
  assert.equal(
    core.inferPickerState("Select a thinking level").model,
    null
  );
  assert.equal(
    core.inferPickerState("Open mode picker, currently Flash Extended").model,
    "flash-3.8"
  );
  assert.equal(
    core.inferPickerState(
      "Выбор режима, сейчас используется Flash-Lite Расширенный"
    ).model,
    "flash-lite-3.5"
  );
});

test("matches model names and version-only labels conservatively", () => {
  assert.equal(core.inferPickerState("3.5").model, "flash-lite-3.5");
  assert.equal(core.inferPickerState("3.8").model, "flash-3.8");
  assert.equal(core.inferPickerState("3.7").model, "flash-3.7");
  assert.equal(core.inferPickerState("3.1").model, "pro-3.1");
  assert.equal(core.inferPickerState("4").model, null);
  assert.equal(core.inferPickerState("4 Carbon").model, "carbon-4");
  assert.equal(core.inferPickerState("4 Argon").model, "argon-4");

  for (const text of [
    "Profile settings",
    "Prompt suggestions",
    "Project Astra",
    "Program options",
    "Flashlight",
    "Carbonate",
    "Argonaut"
  ]) {
    assert.equal(core.inferPickerState(text).model, null, text);
  }

  for (const text of [
    "3.8 Flash and 3.1 Pro",
    "Flash Pro",
    "3.7 Flash and 3.8 Flash",
    "4 Argon and 4 Carbon"
  ]) {
    assert.equal(core.inferPickerState(text).model, null, text);
    assert.equal(core.inferPickerState(text).ambiguous, true, text);
  }
});

test("matches full model labels across surrounding descriptions", () => {
  const carbon = core.getModel("carbon-4");
  assert.equal(core.matchesModelText("Advanced reasoning 4 Carbon", carbon), true);
  assert.equal(core.matchesModelText("4   Carbon Advanced reasoning", "carbon-4"), true);
  assert.equal(core.matchesModelText("Advanced reasoning 4 Carbon", "carbon-4"), true);
  assert.equal(core.matchesModelText("3.1 Prose", core.getModel("pro-3.1")), false);
  assert.equal(core.matchesModelText("3.8 Flash-Lite", core.getModel("flash-3.8")), false);
  assert.equal(core.matchesModelText("Thinking level options", carbon), false);
});

test("does not infer thinking levels from localized picker labels", () => {
  for (const label of ["High", "Medium", "Low", "Средний", "高"]) {
    assert.deepEqual({ ...core.inferPickerState(`Flash ${label}`) }, { model: "flash-3.8" });
  }
});

test("a valid thinkingLevel overrides a stale legacy boolean", () => {
  assert.equal(core.normalizeSettings({ thinkingLevel: "low", extendedThinking: true }).extendedThinking, false);
  assert.equal(core.normalizeSettings({ thinkingLevel: "medium", extendedThinking: false }).extendedThinking, true);
});

test("migrates the former Flash model settings", () => {
  assert.deepEqual(
    {
      ...core.normalizeSettings({
        model: "flash-3.6",
        extendedThinking: false
      })
    },
    { model: "hydrogen-4", thinkingLevel: "low", extendedThinking: false }
  );
  assert.deepEqual(
    {
      ...core.normalizeSettings({
        model: "flash-3.7",
        thinkingLevel: "high"
      })
    },
    { model: "hydrogen-4", thinkingLevel: "high", extendedThinking: true }
  );
});

test("resolves model with fallback when the newer model is not yet rolled out", () => {
  const availableWithout38 = new Set(["3.5 Flash-Lite", "3.7 Flash", "3.1 Pro"]);
  const availableWith38 = new Set([
    "3.5 Flash-Lite",
    "3.8 Flash",
    "3.1 Pro"
  ]);

  const resolvedFallback = core.resolveModelWithFallback("flash-3.8", (model) =>
    availableWithout38.has(model.menuPrefix)
  );
  assert.equal(resolvedFallback?.id, "flash-3.7");

  const resolvedDirect = core.resolveModelWithFallback("flash-3.8", (model) =>
    availableWith38.has(model.menuPrefix)
  );
  assert.equal(resolvedDirect?.id, "flash-3.8");
});

test("migrates all former Flash preferences to Hydrogen without changing thinking", () => {
  for (const model of ["flash-3.6", "flash-3.7", "flash-3.8", "hydrogen-4"]) {
    assert.deepEqual({ ...core.normalizeSettings({ model, thinkingLevel: "medium" }) },
      { model: "hydrogen-4", thinkingLevel: "medium", extendedThinking: true });
  }
});

test("recognizes Hydrogen picker labels without confusing other version 4 models", () => {
  for (const label of ["4 Hydrogen", "Hydrogen", "Hydrogen Medium", "Hydrogen 4", "4 Hydrogen Высокая"]) {
    assert.equal(core.inferPickerState(label).model, "hydrogen-4", label);
  }
  assert.equal(core.inferPickerState("Hydrogenated").model, null);
  assert.equal(core.inferPickerState("4 Hydrogen and 4 Argon").ambiguous, true);
  assert.equal(core.inferPickerState("Hydrogen and Flash").ambiguous, true);
  assert.equal(core.matchesModelText("Everyday help 4 Hydrogen", "hydrogen-4"), true);
});

test("prefers Hydrogen then the newest available legacy Flash", () => {
  for (const [available, expected] of [
    [["hydrogen-4", "flash-3.8", "flash-3.7"], "hydrogen-4"],
    [["flash-3.8", "flash-3.7"], "flash-3.8"],
    [["flash-3.7"], "flash-3.7"],
    [[], "hydrogen-4"]
  ]) {
    assert.equal(core.resolveModelWithFallback("hydrogen-4", (model) => available.includes(model.id)).id, expected);
  }
});

test("excludes Hydrogen and legacy Flash rows from thinking options in a mixed menu", () => {
  const options = [
    { text: "Everyday help 4 Hydrogen" }, { text: "3.8 Flash All-around help" },
    { text: "4 Argon Code & analysis" }, { text: "Low", followsSeparator: true },
    { text: "Medium" }, { text: "High" }
  ];
  assert.equal(core.findThinkingOptionIndex(options, "medium"), 4);
});

test("finds thinking options independently of language in new 3-option UI", () => {
  const russianOptions = [
    { text: "3.5 Flash-Lite Самые быстрые ответы" },
    { text: "3.8 Flash All-around help" },
    { text: "3.1 Pro Advanced reasoning" },
    { text: "Низкая Быстро и эффективно", followsSeparator: true },
    { text: "Средний Сбалансированная глубина" },
    { text: "Высокая Максимально тщательно" }
  ];

  assert.equal(core.findThinkingOptionIndex(russianOptions, "low"), 3);
  assert.equal(core.findThinkingOptionIndex(russianOptions, "medium"), 4);
  assert.equal(core.findThinkingOptionIndex(russianOptions, "high"), 5);
});

test("finds model rows when descriptions come before or after model names", () => {
  const options = [
    { text: "Fastest answers 3.5 Flash-Lite" },
    { text: "3.8 Flash All-around help" },
    { text: "Advanced math and code 3.1 Pro" },
    { text: "Advanced reasoning 4 Argon" },
    { text: "4 Carbon Advanced reasoning" },
    { text: "Низкая Быстро и эффективно", followsSeparator: true },
    { text: "Средний Сбалансированная глубина" },
    { text: "Высокая Максимально тщательно" }
  ];

  assert.deepEqual(JSON.parse(JSON.stringify(core.findThinkingOptions(options))), {
    kind: "levels", indexes: [5, 6, 7]
  });
  assert.equal(core.findThinkingOptionIndex(options, "low"), 5);
});

test("finds legacy single thinking option when only one option exists", () => {
  const legacyRussian = [
    { text: "3.5 Flash-Lite Самые быстрые ответы" },
    { text: "3.7 Flash All-around help" },
    { text: "3.1 Pro Advanced math & code" },
    {
      text: "Расширенные способности к размышлениям Решение сложных проблем",
      followsSeparator: true
    }
  ];

  assert.equal(core.findThinkingOptionIndex(legacyRussian, "high"), 3);
  assert.equal(core.findThinkingOptionIndex(legacyRussian, "low"), 3);
  assert.equal(core.findExtendedOptionIndex(legacyRussian), 3);
});

test("detects the new UI without a separator", () => {
  const options = [
    { text: "3.8 Flash" }, { text: "α" }, { text: "β" }, { text: "γ" }
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(core.findThinkingOptions(options))), {
    kind: "levels", indexes: [1, 2, 3]
  });
  assert.equal(core.findThinkingOptionIndex(options, "low"), 1);
});

test("prefers three radio options when a legacy checkbox is also present", () => {
  const options = [
    { text: "3.8 Flash", isModel: true }, { text: "Old toggle" },
    { text: "α", isRadio: true }, { text: "β", isRadio: true }, { text: "γ", isRadio: true }
  ];
  assert.equal(core.findThinkingOptionIndex(options, "medium"), 3);
});

test("ignores submenu triggers when looking for thinking options", () => {
  const modelMenu = [
    { text: "3.5 Flash-Lite", isModel: true },
    { text: "3.8 Flash", isModel: true },
    { text: "4 Argon", isModel: true },
    { text: "3.1 Pro", isModel: true },
    { text: "More models", isSubmenu: true }
  ];
  assert.equal(core.findThinkingOptions(modelMenu), null);

  const optionsWithLevels = [
    { text: "3.8 Flash", isModel: true },
    { text: "Thinking levels", isSubmenu: true },
    { text: "α", isRadio: true },
    { text: "β", isRadio: true },
    { text: "γ", isRadio: true }
  ];
  assert.deepEqual(
    JSON.parse(JSON.stringify(core.findThinkingOptions(optionsWithLevels))),
    { kind: "levels", indexes: [2, 3, 4] }
  );
});

test("rejects incomplete or ambiguous thinking groups", () => {
  assert.equal(core.findThinkingOptions([{ text: "α", isRadio: true }]), null);
  assert.equal(core.findThinkingOptions([{ text: "α" }, { text: "β" }]), null);
  assert.equal(core.findThinkingOptions(Array.from({ length: 4 }, (_, i) => ({ text: String(i) }))), null);
  assert.equal(core.findThinkingOptionIndex([{ text: "α" }], "unknown"), -1);
});

test("resolves the account-scoped usage page path and detects usage routes", () => {
  assert.equal(core.getUsagePagePath("/app"), "/usage");
  assert.equal(core.getUsagePagePath("/app/ac710a3d8eb02925"), "/usage");
  assert.equal(core.getUsagePagePath("/u/0/app"), "/u/0/usage");
  assert.equal(core.getUsagePagePath("/u/1/app/xyz"), "/u/1/usage");
  assert.equal(core.getUsagePagePath("/u/2/usage"), "/u/2/usage");
  assert.equal(core.getUsagePagePath(""), "/usage");

  assert.equal(core.isUsagePagePath("/usage"), true);
  assert.equal(core.isUsagePagePath("/usage/"), true);
  assert.equal(core.isUsagePagePath("/u/1/usage"), true);
  assert.equal(core.isUsagePagePath("/app"), false);
  assert.equal(core.isUsagePagePath("/app/usage"), false);
});

test("parses single and multi-chunk SSR relay preload usage HTML", () => {
  const wrapRelay = (events) =>
    `<script type="application/json" data-bg3-relay-preload nonce="abc">${JSON.stringify({ events })}</script>`;

  const singlePayload = JSON.stringify([
    {
      data: {
        viewer: {
          rpcs: {
            getUsageInfo: {
              subscriptionTier: "TIER1",
              pools: [
                {
                  poolType: "GXU_WEEKLY",
                  percentageUsed: 0.05773841,
                  gxu: { windowRefreshesAt: "2026-11-24T05:00:45.251585Z" }
                },
                {
                  poolType: "GXU_FIVE_HOURLY",
                  percentageUsed: 0.284,
                  gxu: { windowRefreshesAt: "2026-11-22T02:00:45.251404Z" }
                }
              ]
            }
          }
        }
      },
      path: []
    }
  ]);

  const parsedSingle = core.parseUsageHtml(
    `<html><body>${wrapRelay([{ id: "usage:0", kind: "chunk", chunk: singlePayload }])}</body></html>`
  );
  assert.deepEqual(JSON.parse(JSON.stringify(parsedSingle)), {
    fiveHour: {
      usedPct: 28,
      leftPct: 72,
      resetsAtMs: Date.parse("2026-11-22T02:00:45.251404Z")
    },
    weekly: {
      usedPct: 6,
      leftPct: 94,
      resetsAtMs: Date.parse("2026-11-24T05:00:45.251585Z")
    }
  });

  // Split across two relay preload script tags with the same stream id
  const splitAt = Math.floor(singlePayload.length / 2);
  const parsedSplit = core.parseUsageHtml(
    wrapRelay([{ id: "other:0", kind: "chunk", chunk: "{}" }]) +
    wrapRelay([{ id: "usage:0", kind: "chunk", chunk: singlePayload.slice(0, splitAt) }]) +
    wrapRelay([{ id: "usage:0", kind: "chunk", chunk: singlePayload.slice(splitAt) }])
  );
  assert.deepEqual(JSON.parse(JSON.stringify(parsedSplit)), JSON.parse(JSON.stringify(parsedSingle)));

  // Boundary values & missing weekly pool
  const onlyFiveHour = JSON.stringify({
    data: {
      viewer: {
        rpcs: {
          getUsageInfo: {
            pools: [
              {
                poolType: "GXU_FIVE_HOURLY",
                percentageUsed: 1.0,
                gxu: { windowRefreshesAt: "2026-11-22T07:00:00.000Z" }
              }
            ]
          }
        }
      }
    }
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(core.parseUsageHtml(wrapRelay([{ id: "u:1", kind: "chunk", chunk: onlyFiveHour }])))),
    {
      fiveHour: {
        usedPct: 100,
        leftPct: 0,
        resetsAtMs: Date.parse("2026-11-22T07:00:00.000Z")
      },
      weekly: null
    }
  );

  // Invalid or missing HTML/pools
  assert.equal(core.parseUsageHtml(""), null);
  assert.equal(core.parseUsageHtml(null), null);
  assert.equal(core.parseUsageHtml("<html><body>no usage here</body></html>"), null);
  assert.equal(
    core.parseUsageHtml(wrapRelay([{ id: "u:1", kind: "chunk", chunk: JSON.stringify({ data: { viewer: { rpcs: { getUsageInfo: { pools: [{ poolType: "GXU_WEEKLY", percentageUsed: 0.1, gxu: { windowRefreshesAt: "2026-11-24T00:00:00Z" } }] } } } } }) }])),
    null
  );
});

test("parses usage pools under the conditional viewer branch", () => {
  const gxu = { windowRefreshesAt: "2026-12-03T12:00:00Z" };
  const fiveHour = { poolType: "GXU_FIVE_HOURLY", percentageUsed: 0.3, gxu };
  const weekly = { poolType: "GXU_WEEKLY", percentageUsed: 0.1, gxu };

  for (const legacyRpcs of [undefined, { getUsageInfo: { pools: [weekly] } }]) {
    const chunk = JSON.stringify([{
      data: {
        viewer: {
          rpcs: legacyRpcs,
          if_can_see_usage_limits: { rpcs: { getUsageInfo: { pools: [weekly, fiveHour] } } }
        }
      },
      path: []
    }]);
    const events = [{ id: "usage:0", kind: "chunk", chunk }];
    const html = `<script data-bg3-relay-preload>${JSON.stringify({ events })}</script>`;
    const parsed = core.parseUsageHtml(html);

    assert.equal(parsed?.fiveHour?.leftPct, 70);
    assert.equal(parsed?.weekly?.leftPct, 90);
  }
});

test("formats remaining time concisely across locales", () => {
  const min = 60_000;
  const hour = 60 * min;

  assert.equal(core.formatRemainingTime(5 * hour, "ru"), "5ч");
  assert.equal(core.formatRemainingTime(4 * hour + 27 * min, "ru"), "4ч 27м");
  assert.equal(core.formatRemainingTime(45 * min, "ru"), "45м");
  assert.equal(core.formatRemainingTime(20_000, "ru"), "<1м");
  assert.equal(core.formatRemainingTime(0, "ru"), "0м");
  assert.equal(core.formatRemainingTime(-5000, "ru"), "0м");

  assert.equal(core.formatRemainingTime(5 * hour, "en-GB"), "5h");
  assert.equal(core.formatRemainingTime(4 * hour + 27 * min, "en"), "4h 27m");
  assert.equal(core.formatRemainingTime(45 * min, "en"), "45m");
  assert.equal(core.formatRemainingTime(15_000, "en"), "<1m");
  assert.equal(core.formatRemainingTime(0, "en"), "0m");

  assert.equal(core.formatRemainingTime(2 * hour + 10 * min, "zh-CN"), "2小时 10分");
});
