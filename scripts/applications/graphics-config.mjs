// Shared tabbed V2 form for editing templateMacro graphics options.
// Reused for per-template config, world defaults, and placement-time overrides.

import { MODULE, LINE_TYPES, TRIGGERS } from "../constants.mjs";
import { FILL_TYPES, DEFAULT_PATTERN_TEXTURE, shouldUseCustomRender } from "../patternFill.mjs";
import { buildPulseAnimation, hexToInt, sampleColorAnimation } from "../color-animation.mjs";
import { easingFunctions } from "../easing.mjs";
import { isTmfxActive, readTmfxEffect, tmfxPresetNames, tmfxPresetTexture, TMFX_CUSTOM, TMFX_NONE, TMFX_TEXTURE_DIR } from "../tmfx-compat.mjs";

const EASING_BUTTONS = [
  { key: "linear",         label: "Linear",       svg: "M0,100 L100,0" },
  { key: "easeInCubic",    label: "Ease In",      svg: "M0,100 C32,100 67,100 100,0" },
  { key: "easeOutCubic",   label: "Ease Out",     svg: "M0,100 C33,0 68,0 100,0" },
  { key: "easeInOutCubic", label: "Ease In/Out",  svg: "M0,100 C65,100 35,0 100,0" }
];

function intToHex(n) {
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return "#" + [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("");
}

function rgbaCss(n, alpha = 1) {
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

const MODES = { TEMPLATE: "template", DEFAULTS: "defaults", PLACEMENT: "placement", ENTRY: "entry" };

const SHOWN_KEYS = [
  "t", "x", "y", "elevation", "sort", "direction", "angle", "distance", "width",
  "borderColorNative", "fillColorNative", "textureNative", "hidden",
  "tmfxPreset", "tmfxTint", "tmfxOpacity"
];

const ZONE_LABELS = {
  danger: "Dangerous Zone",
  status: "Status Zone",
  difficult: "Difficult Terrain"
};

const ACTION_TYPES = { CODE: "code", MACRO: "macro", EFFECT: "effect" };

const ACTION_ICON = {
  [ACTION_TYPES.CODE]: "fa-code",
  [ACTION_TYPES.MACRO]: "fa-cube",
  [ACTION_TYPES.EFFECT]: "fa-bolt"
};

function makeAction(overrides = {}) {
  return {
    id: foundry.utils.randomID(),
    trigger: "whenEntered",
    actionType: ACTION_TYPES.CODE,
    targetFilter: "ALL",
    asGM: false,
    code: "",
    macroUuid: "",
    effectName: "",
    effectMode: "apply",
    ...overrides
  };
}

function _listTargetFilterGroups() {
  const flat = [{ value: "ALL", label: "All" }];
  const groups = [
    { label: "Token Disposition", options: [
      { value: "FRIENDLY", label: "Friendly" },
      { value: "NEUTRAL", label: "Neutral" },
      { value: "HOSTILE", label: "Hostile" }
    ]}
  ];
  const types = Object.keys(game.model?.Actor ?? {}).filter(t => t !== "base");
  if (types.length) {
    groups.push({ label: "Type", options: types.map(t => {
      const localized = game.i18n.localize(`TYPES.Actor.${t}`);
      return { value: `ACTORTYPE_${t}`, label: localized === `TYPES.Actor.${t}` ? t : localized };
    })});
  }
  // advanced teams from token-factions, only when its advanced teams are on
  const teams = game.modules.get("token-factions")?.api?.getTeams?.() ?? [];
  if (teams.length) {
    groups.push({ label: "Advanced Team", options: teams.filter(team => team?.id).map(team => ({ value: `TEAM_${team.id}`, label: team.name ?? team.id })) });
  }
  return { flat, groups };
}

function _listStatusEffects() {
  const entries = (CONFIG.statusEffects ?? [])
    .filter(status => status?.id)
    .map(status => ({ value: status.id, label: game.i18n.localize(status.name ?? status.label ?? status.id) }));
  entries.sort((left, right) => left.label.localeCompare(right.label));
  return entries;
}

const DEFAULT_STATE = () => ({
  // Entry mode (library entry editing)
  entryName: "New Template",
  entryIcon: "fa-circle",
  // Native MeasuredTemplate fields (template mode only)
  t: "circle",
  x: 0,
  y: 0,
  elevation: 0,
  sort: 0,
  direction: 0,
  angle: 0,
  distance: 1,
  width: 1,
  borderColorNative: "#000000",
  fillColorNative: "#0d0d0d",
  textureNative: "",
  hidden: false,
  // TokenMagic FX fields
  tmfxPreset: "NOFX",
  tmfxTint: "",
  tmfxOpacity: 1,
  tmfxCustomCount: 0,
  attachedTokenId: "",
  // Rendering mode
  useCustomRender: false,
  // Geometry
  radiusOffset: 0,
  // Border
  lineType: LINE_TYPES.SOLID,
  lineWidth: 2,
  lineColor: "#000000",
  lineOpacity: 0.5,
  lineDashSize: 15,
  lineGapSize: 10,
  lineDashOffsetAnimation: 0,
  lineColorAnimation: null,
  // Fill
  fillType: FILL_TYPES.SOLID,
  fillColor: "#000000",
  fillOpacity: 0.25,
  fillColorAnimation: null,
  fillTexture: DEFAULT_PATTERN_TEXTURE,
  fillTextureOffset: { x: 0, y: 0 },
  fillTextureOffsetAnimation: null,
  fillTextureScale: { x: 100, y: 100 },
  fillTextureRotation: 0,
  fillTextureRotateWithTemplate: false,
  fillTextureCentered: false,
  aboveTokens: false,
  fillTextureScaleWithSize: false,
  fillTextureSourceColor: false,
  // Label
  centerLabel: "",
  font: "",
  textSize: null,
  textColor: "#ffffff",
  textOpacity: 1,
  textStrokeThickness: 4,
  textStrokeColor: "#000000",
  textShadowAmount: 0,
  textShadowColor: "#000000",
  textShadowOpacity: 1,
  // Difficult terrain (read by lancer-automations movement cost)
  movementPenalty: 0,
  flatMovementPenalty: true,
  elevationGated: false,
  elevationRangeManual: false,
  elevationRange: 0,
  innerRadius: 0,
  laLineOfSight: true,
  // Actions (template mode only)
  actions: []
});

function settingKey(zoneType, field) {
  const prefix = zoneType === "difficult" ? "difficultTerrainDefault" : `${zoneType}ZoneDefault`;
  return `${prefix}${field}`;
}

function readDefaults(zoneType) {
  const state = DEFAULT_STATE();
  for (const field of Object.keys(state)) {
    if (field === "macros") continue;
    const key = settingKey(zoneType, field.charAt(0).toUpperCase() + field.slice(1));
    try {
      const value = game.settings.get(MODULE, key);
      if (value !== undefined && value !== null) state[field] = value;
    } catch {
      // Setting not registered, fall back to default
    }
  }
  return state;
}

function readTemplateDoc(doc) {
  const state = DEFAULT_STATE();
  const flag = (key, fallback) => doc.getFlag(MODULE, key) ?? fallback;
  // Native template fields
  state.t = doc.t ?? "circle";
  state.x = doc.x ?? 0;
  state.y = doc.y ?? 0;
  state.elevation = doc.elevation ?? 0;
  state.sort = doc.sort ?? 0;
  state.direction = doc.direction ?? 0;
  state.angle = doc.angle ?? 0;
  state.distance = doc.distance ?? 1;
  state.width = doc.width ?? 1;
  state.borderColorNative = doc._source.borderColor ?? "#000000";
  state.fillColorNative = doc._source.fillColor ?? "#0d0d0d";
  state.textureNative = doc._source.texture ?? "";
  state.hidden = !!doc.hidden;
  const tmfxEffect = readTmfxEffect(doc);
  state.tmfxPreset = tmfxEffect.preset;
  state.tmfxCustomCount = tmfxEffect.customCount;
  state.tmfxTint = tmfxEffect.tint;
  state.tmfxOpacity = tmfxEffect.opacity;
  state.attachedTokenId = flag("attachedTokenId", "");
  state.useCustomRender = shouldUseCustomRender(doc);
  state.radiusOffset = flag("radiusOffset", 0);
  state.lineType = flag("lineType", LINE_TYPES.SOLID);
  state.lineWidth = flag("lineWidth", 2);
  state.lineColor = flag("lineColor", doc.borderColor ?? "#000000");
  state.lineOpacity = flag("lineOpacity", doc.getFlag(MODULE, "borderOpacity") ?? 0.5);
  state.lineDashSize = flag("lineDashSize", 15);
  state.lineGapSize = flag("lineGapSize", 10);
  state.lineDashOffsetAnimation = flag("lineDashOffsetAnimation", 0);
  state.lineColorAnimation = flag("lineColorAnimation", null);
  state.fillType = flag("fillType", FILL_TYPES.SOLID);
  state.fillColor = flag("fillColor", doc.fillColor ?? "#000000");
  state.fillOpacity = flag("fillOpacity", 0.25);
  state.fillColorAnimation = flag("fillColorAnimation", null);
  state.fillTexture = flag("fillTexture", DEFAULT_PATTERN_TEXTURE);
  state.fillTextureOffset = flag("fillTextureOffset", { x: 0, y: 0 });
  state.fillTextureOffsetAnimation = flag("fillTextureOffsetAnimation", null);
  state.fillTextureScale = flag("fillTextureScale", { x: 100, y: 100 });
  state.fillTextureRotation = flag("fillTextureRotation", 0);
  state.fillTextureRotateWithTemplate = !!flag("fillTextureRotateWithTemplate", false);
  state.fillTextureCentered = !!flag("fillTextureCentered", false);
  state.aboveTokens = !!flag("aboveTokens", false);
  state.fillTextureScaleWithSize = !!flag("fillTextureScaleWithSize", false);
  state.fillTextureSourceColor = !!flag("fillTextureSourceColor", false);
  state.centerLabel = flag("centerLabel", "");
  state.font = flag("font", "");
  state.textSize = flag("textSize", null);
  state.textColor = flag("textColor", "#ffffff");
  state.textOpacity = flag("textOpacity", 1);
  state.textStrokeThickness = flag("textStrokeThickness", 4);
  state.textStrokeColor = flag("textStrokeColor", "#000000");
  state.textShadowAmount = flag("textShadowAmount", 0);
  state.textShadowColor = flag("textShadowColor", "#000000");
  state.textShadowOpacity = flag("textShadowOpacity", 1);
  state.movementPenalty = flag("movementPenalty", 0);
  state.flatMovementPenalty = flag("flatMovementPenalty", true);
  state.elevationGated = !!flag("elevationGated", false);
  state.elevationRangeManual = !!flag("elevationRangeManual", false);
  state.elevationRange = flag("elevationRange", 0);
  state.innerRadius = flag("innerRadius", 0);
  state.laLineOfSight = !!flag("laLineOfSight", false);

  const storedActions = flag("actions", null);
  if (Array.isArray(storedActions) && storedActions.length) {
    state.actions = storedActions.map(a => makeAction(a));
  } else {
    state.actions = [];
    for (const trig of TRIGGERS) {
      if (trig === "never") continue;
      const legacy = doc.getFlag(MODULE, trig);
      if (legacy?.command) {
        state.actions.push(makeAction({
          trigger: trig,
          actionType: ACTION_TYPES.CODE,
          code: legacy.command,
          asGM: !!legacy.asGM
        }));
      }
    }
  }
  return state;
}

const { DocumentSheetV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class TemplatemacroGraphicsConfig extends HandlebarsApplicationMixin(DocumentSheetV2) {
  static DEFAULT_OPTIONS = {
    id: "templatemacro-graphics-config",
    classes: ["templatemacro", "tmac-graphics-config"],
    tag: "form",
    window: { title: "Template Macro Sheet", resizable: true },
    position: { width: 640, height: "auto" },
    form: {
      handler: TemplatemacroGraphicsConfig._formHandler,
      submitOnChange: false,
      closeOnSubmit: true
    }
  };

  static PARTS = {
    body: { template: "modules/templatemacro/templates/graphics-config.html" }
  };

  // DocumentSheetV2 demands a real Document. Our entry/placement/defaults openers have none, so pass a throwaway.
  static _migrateConstructorParams(first) {
    if (first?.document instanceof foundry.abstract.Document) return first;
    const stub = new (getDocumentClass("MeasuredTemplate"))({ t: "circle", x: 0, y: 0, distance: 1 });
    return { ...first, document: stub };
  }

  constructor(options = {}) {
    super(options);
    // Only Foundry's doc-sheet path omits mode and passes a real document. Our openers always set mode.
    if (options.mode) {
      this.mode = options.mode;
      this.target = options.target;
      this.zoneType = options.zoneType;
      this.onSubmit = options.onSubmit;
    } else {
      this.mode = MODES.TEMPLATE;
      this.target = options.document;
    }
    this._formState = this._initState();
    this._activeTab = this.mode === MODES.TEMPLATE ? "template" : "border";
    this._editingActionId = null;
    if (this._isTemplateDoc()) this._readFromDocument();
  }

  _isTemplateDoc() {
    return this.mode === MODES.TEMPLATE && this.target?.documentName === "MeasuredTemplate";
  }

  _shownValues() {
    return Object.fromEntries(SHOWN_KEYS.map(key => [key, this._formState[key]]));
  }

  _readFromDocument() {
    this._formState = readTemplateDoc(this.target);
    this._originalSnapshot = this._captureDocSnapshot();
    this._saved = false;
    this._shown = this._shownValues();
  }

  _syncTmfxFromDocument() {
    const live = readTmfxEffect(this.target);
    const state = this._formState;
    const docValues = { tmfxPreset: live.preset, tmfxTint: live.tint, tmfxOpacity: live.opacity };
    for (const [key, value] of Object.entries(docValues)) {
      if (state[key] !== this._shown?.[key] || value === this._shown[key]) continue;
      state[key] = value;
      this._shown[key] = value;
    }
    state.tmfxCustomCount = live.customCount;
  }

  // bypass doc-sheet defaults that assume a real document with .pack/.testUserPermission
  get isEditable() { return true; }
  _canRender() { return true; }
  _canUserView() { return true; }
  _canUserEdit() { return true; }

  _captureDocSnapshot() {
    const doc = this.target;
    return foundry.utils.deepClone({
      t: doc.t, x: doc.x, y: doc.y, elevation: doc.elevation, sort: doc.sort,
      direction: doc.direction, angle: doc.angle, distance: doc.distance, width: doc.width,
      borderColor: doc._source.borderColor, fillColor: doc._source.fillColor, texture: doc._source.texture, hidden: doc.hidden,
      tmacFlags: doc.flags?.templatemacro ?? {},
      tokenmagicFlags: doc.flags?.tokenmagic ?? null
    });
  }

  _initState() {
    if (this.mode === MODES.TEMPLATE && this.target?.documentName === "MeasuredTemplate")
      return readTemplateDoc(this.target);
    if (this.mode === MODES.DEFAULTS && this.zoneType)
      return readDefaults(this.zoneType);
    if (this.mode === MODES.PLACEMENT && this.target && typeof this.target === "object")
      return { ...DEFAULT_STATE(), ...this.target };
    if (this.mode === MODES.ENTRY && this.target && typeof this.target === "object") {
      return {
        ...DEFAULT_STATE(),
        ...(this.target.graphicsState ?? {}),
        entryName: this.target.name ?? "New Template",
        entryIcon: this.target.icon ?? "fa-circle"
      };
    }
    return DEFAULT_STATE();
  }

  get title() {
    if (this.mode === MODES.TEMPLATE) {
      const t = this.target;
      return t?.id ? `Template Macro: ${t.t ?? "Template"} @ ${t.x},${t.y}` : "Template Macro Sheet";
    }
    const z = ZONE_LABELS[this.zoneType] ?? "Zone";
    if (this.mode === MODES.DEFAULTS) return `${z} Defaults`;
    return `${z} Graphics`;
  }

  async _prepareContext(options = {}) {
    if (this._isTemplateDoc()) {
      if (options.isFirstRender) this._readFromDocument();
      else this._syncTmfxFromDocument();
    }
    const s = this._formState;
    const showMacros = this.mode === MODES.TEMPLATE || this.mode === MODES.PLACEMENT || this.mode === MODES.ENTRY;
    const showTemplate = this.mode === MODES.TEMPLATE;
    const showEntryHeader = this.mode === MODES.ENTRY;
    const entryId = showEntryHeader ? (this.target?.id ?? "") : "";
    const templateTypes = [
      { value: "circle", label: "Circle", selected: s.t === "circle" },
      { value: "rect", label: "Rectangle", selected: s.t === "rect" },
      { value: "cone", label: "Cone", selected: s.t === "cone" },
      { value: "ray", label: "Ray", selected: s.t === "ray" }
    ];
    const sceneTokens = (showTemplate && this.target?.parent?.tokens?.contents) || [];
    const tokenOptions = sceneTokens.map(t => ({
      value: t.id,
      label: t.name,
      selected: t.id === s.attachedTokenId
    }));
    tokenOptions.unshift({ value: "", label: "None", selected: !s.attachedTokenId });
    const hasTokenMagic = isTmfxActive();
    const showEffects = hasTokenMagic && (this.mode === MODES.TEMPLATE || this.mode === MODES.ENTRY);
    const triggerLabel = (trigger) => game.i18n.localize(`TEMPLATEMACRO.${trigger}`);
    const triggerOptions = TRIGGERS.filter(trigger => trigger !== "never").map(trigger => ({ value: trigger, label: triggerLabel(trigger) }));
    const actionTypeOptions = [
      { value: ACTION_TYPES.CODE, label: "Code" },
      { value: ACTION_TYPES.MACRO, label: "Macro" },
      { value: ACTION_TYPES.EFFECT, label: "Effect" }
    ];
    const effectModeOptions = [
      { value: "apply", label: "Apply" },
      { value: "remove", label: "Remove" }
    ];
    const _filters = _listTargetFilterGroups();
    const statusEffects = _listStatusEffects();
    const actionRows = (s.actions ?? []).map((a, i) => {
      const macroName = a.actionType === ACTION_TYPES.MACRO && a.macroUuid
        ? (fromUuidSync(a.macroUuid)?.name ?? a.macroUuid)
        : "";
      const knownStatus = statusEffects.find(status => status.value === a.effectName);
      const statusOptions = [{ value: "", label: "None", selected: !a.effectName }];
      if (a.effectName && !knownStatus)
        statusOptions.push({ value: a.effectName, label: `${a.effectName} (missing)`, selected: true });
      for (const status of statusEffects)
        statusOptions.push({ ...status, selected: status.value === a.effectName });
      const firstCodeLine = (a.code ?? "").split("\n").map(line => line.trim()).find(Boolean) ?? "";
      const effectVerb = a.effectMode === "remove" ? "Remove" : "Apply";
      const summary = a.actionType === ACTION_TYPES.CODE
        ? (firstCodeLine.slice(0, 60) || "(empty)")
        : a.actionType === ACTION_TYPES.MACRO
          ? (macroName || "(no macro)")
          : `${effectVerb} ${knownStatus?.label || a.effectName || "(no effect)"}`;
      const filterValue = a.targetFilter ?? "ALL";
      const filterOption = [..._filters.flat, ..._filters.groups.flatMap(group => group.options)].find(option => option.value === filterValue);
      return {
        statusOptions,
        index: i,
        ...a,
        icon: ACTION_ICON[a.actionType] ?? "fa-code",
        summary,
        triggerLabel: triggerLabel(a.trigger),
        triggerHint: game.i18n.localize(`TEMPLATEMACRO.${a.trigger}Desc`),
        filterLabel: filterValue === "ALL" ? "" : (filterOption?.label ?? filterValue),
        editing: this._editingActionId === a.id,
        triggerOptions: triggerOptions.map(o => ({ ...o, selected: o.value === a.trigger })),
        actionTypeOptions: actionTypeOptions.map(o => ({ ...o, selected: o.value === a.actionType })),
        effectModeOptions: effectModeOptions.map(o => ({ ...o, selected: o.value === a.effectMode })),
        targetFilterFlat: _filters.flat.map(o => ({ ...o, selected: o.value === (a.targetFilter ?? "ALL") })),
        targetFilterGroups: _filters.groups.map(g => ({
          label: g.label,
          options: g.options.map(o => ({ ...o, selected: o.value === (a.targetFilter ?? "ALL") }))
        })),
        isCode: a.actionType === ACTION_TYPES.CODE,
        isMacro: a.actionType === ACTION_TYPES.MACRO,
        isEffect: a.actionType === ACTION_TYPES.EFFECT
      };
    });
    return {
      mode: this.mode,
      showMacros,
      showTemplate,
      showEntryHeader,
      entryId,
      isTemplateMode: this.mode === MODES.TEMPLATE,
      hasTerrainHeightTools: !!game.modules.get("terrain-height-tools")?.active,
      defaultTextSize: game.settings.get(MODULE, "centerLabelSize") ?? 12,
      fontOptions: [
        { value: "", label: "Default", selected: !s.font },
        ...Object.keys(CONFIG.fontDefinitions ?? {}).sort().map(family => ({
          value: family,
          label: family,
          selected: s.font === family
        }))
      ],
      hasLancerAutomations: !!game.modules.get("lancer-automations")?.active,
      hasTokenMagic,
      showEffects,
      tmfx: showEffects ? this._tmfxContext() : null,
      isCircle: s.t === "circle",
      isCone: s.t === "cone",
      isRay: s.t === "ray",
      directionShown: Math.round((Number(s.direction) || 0) * 10) / 10,
      bandHeightShown: s.elevationRangeManual ? s.elevationRange : (showTemplate ? s.distance : ""),
      templateTypes,
      tokenOptions,
      state: s,
      activeTab: this._activeTab,
      lineTypes: [
        { value: LINE_TYPES.NONE, label: "None", selected: s.lineType === LINE_TYPES.NONE },
        { value: LINE_TYPES.SOLID, label: "Solid", selected: s.lineType === LINE_TYPES.SOLID },
        { value: LINE_TYPES.DASHED, label: "Dashed", selected: s.lineType === LINE_TYPES.DASHED }
      ],
      fillTypes: [
        { value: FILL_TYPES.NONE, label: "None", selected: s.fillType === FILL_TYPES.NONE },
        { value: FILL_TYPES.SOLID, label: "Solid", selected: s.fillType === FILL_TYPES.SOLID },
        { value: FILL_TYPES.PATTERN, label: "Pattern", selected: s.fillType === FILL_TYPES.PATTERN }
      ],
      actionRows,
      lineAnimationOn: !!s.lineColorAnimation,
      fillAnimationOn: !!s.fillColorAnimation,
      textureOffsetAnimationOn: !!s.fillTextureOffsetAnimation,
      offsetScrolling: !!s.fillTextureOffsetAnimation && !s.fillTextureCentered,
      hasFill: s.fillType !== FILL_TYPES.NONE,
      hasTexture: s.fillType === FILL_TYPES.PATTERN,
      hasLine: s.lineType !== LINE_TYPES.NONE,
      isDashed: s.lineType === LINE_TYPES.DASHED
    };
  }

  _tmfxContext() {
    const state = this._formState;
    const names = tmfxPresetNames();
    const preset = state.tmfxPreset ?? TMFX_NONE;
    const isTemplate = this.mode === MODES.TEMPLATE;
    const options = [{ value: TMFX_NONE, label: "None", selected: preset === TMFX_NONE }];
    if (preset === TMFX_CUSTOM)
      options.push({ value: TMFX_CUSTOM, label: `Custom filters (${state.tmfxCustomCount || 1})`, selected: true });
    else if (preset !== TMFX_NONE && !names.includes(preset))
      options.push({ value: preset, label: `${preset} (missing)`, selected: true });
    for (const name of names)
      options.push({ value: name, label: name, selected: name === preset });

    let note = "";
    if (preset === TMFX_CUSTOM)
      note = "Set in the Token Magic editor. Picking a preset here replaces them.";
    else if (state.useCustomRender && preset !== TMFX_NONE)
      note = "Drawn over the Advanced fill, on the whole shape. The hole and culled cells are not cut out.";

    const hints = [];
    if (isTemplate && !state.useCustomRender)
      hints.push({ icon: "fa-image", text: "Texture: Template tab, Look." });
    const isPreset = preset !== TMFX_NONE && preset !== TMFX_CUSTOM;
    if (isTemplate && isPreset && !state.textureNative && !tmfxPresetTexture(preset))
      hints.push({ icon: "fa-circle-info", text: "No texture: the effect only shows on the outline." });

    return {
      active: preset !== TMFX_NONE,
      options,
      note,
      noteIcon: "fa-circle-info",
      hints,
      canEdit: isTemplate && game.user.isGM && !!window.TokenMagic?.filterEditor,
      showTexture: isTemplate && state.useCustomRender
    };
  }

  _onRender(_context, _options) {
    const html = $(this.element);

    html.find("[data-tmac-tab]").on("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const tab = ev.currentTarget.dataset.tmacTab;
      this._activeTab = tab;
      html.find("[data-tmac-tab]").removeClass("active");
      html.find(`[data-tmac-tab="${tab}"]`).addClass("active");
      html.find("[data-tmac-pane]").hide();
      html.find(`[data-tmac-pane="${tab}"]`).show();
    });
    html.find(`[data-tmac-tab="${this._activeTab}"]`).addClass("active");
    html.find("[data-tmac-pane]").hide();
    html.find(`[data-tmac-pane="${this._activeTab}"]`).show();

    html.find("input[name='useCustomRender']").on("change", (ev) => {
      this._snapshot(html);
      this._formState.useCustomRender = !!ev.currentTarget.checked;
      this.render();
    });

    html.find("select[name='lineType']").on("change", (ev) => {
      this._snapshot(html);
      this._formState.lineType = Number(ev.currentTarget.value);
      this.render();
    });
    html.find("select[name='fillType']").on("change", (ev) => {
      this._snapshot(html);
      this._formState.fillType = Number(ev.currentTarget.value);
      this.render();
    });
    html.find("input[name='fillTextureCentered']").on("change", (ev) => {
      this._snapshot(html);
      this._formState.fillTextureCentered = !!ev.currentTarget.checked;
      this.render();
    });

    html.find("[data-tmac-anim-set]").on("click", (ev) => {
      const { tmacAnimSet: which, tmacAnimMode: mode } = ev.currentTarget.dataset;
      const animated = mode === "animated";
      const key = which === "offset" ? "fillTextureOffsetAnimation" : this._animKey(which);
      if (!!this._formState[key] === animated) return;
      this._snapshot(html);
      const state = this._formState;
      if (!animated) state[key] = null;
      else if (which === "line") state[key] = buildPulseAnimation(state.lineColor, state.lineOpacity, 2500);
      else if (which === "fill") state[key] = buildPulseAnimation(state.fillColor, state.fillOpacity, 2500);
      else state[key] = { x: 30, y: 0 };
      this.render();
      this._scheduleLiveApply();
    });

    html.find("[data-tmac-turn-on]").on("click", (ev) => {
      ev.preventDefault();
      this._snapshot(html);
      this._formState.useCustomRender = true;
      this.render();
      this._scheduleLiveApply();
    });

    html.find("select[name='t'], select[name='tmfxPreset'], input[name='elevationGated'], select[name='elevationRangeManual']").on("change", () => {
      this._snapshot(html);
      this.render();
    });

    html.find("color-picker[name='tmfxTint']").on("change", (ev) => {
      ev.currentTarget.classList.toggle("tmac-swatch-empty", !ev.currentTarget.value);
    });

    html.find("[data-tmac-tmfx-editor]").on("click", (ev) => {
      ev.preventDefault();
      if (this.mode === MODES.TEMPLATE && this.target?.id)
        window.TokenMagic?.filterEditor?.(this.target);
    });

    html.find("[data-tmac-action-add]").on("click", () => {
      this._snapshot(html);
      const newAction = makeAction();
      this._formState.actions.push(newAction);
      this._editingActionId = newAction.id;
      this._activeTab = "macros";
      this.render();
    });

    html.find("[data-tmac-action-edit]").on("click", (ev) => {
      this._snapshot(html);
      const id = ev.currentTarget.dataset.tmacActionEdit;
      this._editingActionId = this._editingActionId === id ? null : id;
      this.render();
    });

    html.find("[data-tmac-action-remove]").on("click", (ev) => {
      this._snapshot(html);
      const id = ev.currentTarget.dataset.tmacActionRemove;
      this._formState.actions = this._formState.actions.filter(a => a.id !== id);
      if (this._editingActionId === id) this._editingActionId = null;
      this.render();
    });

    html.find("[data-tmac-action-duplicate]").on("click", (ev) => {
      this._snapshot(html);
      const id = ev.currentTarget.dataset.tmacActionDuplicate;
      const src = this._formState.actions.find(a => a.id === id);
      if (!src) return;
      const { id: _sourceId, ...copy } = src;
      const dup = makeAction(copy);
      this._formState.actions.push(dup);
      this._editingActionId = dup.id;
      this.render();
    });

    html.find("[data-tmac-action-actiontype]").on("change", (ev) => {
      this._snapshot(html);
      const id = ev.currentTarget.dataset.tmacActionActiontype;
      const action = this._formState.actions.find(a => a.id === id);
      if (action) action.actionType = ev.currentTarget.value;
      this.render();
    });

    html.find(".tmac-file-pick").on("click", (ev) => {
      ev.preventDefault();
      const target = ev.currentTarget.dataset.target;
      const input = html.find(`input[name='${target}']`)[0];
      new FilePicker({
        type: "imagevideo",
        current: input?.value,
        callback: (path) => { if (input) input.value = path; }
      }).browse();
    });

    html.find(".tmac-entry-copy-id").on("click", (ev) => {
      ev.preventDefault();
      const id = ev.currentTarget.dataset.entryId;
      if (!id) return;
      game.clipboard.copyPlainText(id);
      ui.notifications.info(`Copied ID: ${id}`);
    });

    html.find(".tmac-entry-pick-icon").on("click", (ev) => {
      ev.preventDefault();
      const input = html.find('input[name="entryIcon"]')[0];
      new FilePicker({
        type: "image",
        current: input?.value,
        callback: (path) => { if (input) input.value = path; }
      }).browse();
    });

    html.find(".tmac-macro-input").on("dragover", (ev) => ev.preventDefault());
    html.find(".tmac-macro-input").on("drop", async (ev) => {
      ev.preventDefault();
      let data;
      try { data = JSON.parse(ev.originalEvent.dataTransfer.getData("text/plain")); } catch { return; }
      if (data?.type !== "Macro") return;
      const uuid = data.uuid ?? `Macro.${data.id}`;
      ev.currentTarget.value = uuid;
      const id = ev.currentTarget.dataset.tmacActionMacro;
      const action = this._formState.actions.find(a => a.id === id);
      if (action) action.macroUuid = uuid;
      this.render();
    });

    this._mountAnimPreview(html, "line");
    this._mountAnimPreview(html, "fill");
    this._startAnimTracker(html);

    html.find(".tmac-sheet-tht-style").on("click", (ev) => {
      ev.preventDefault();
      this._applyTerrainTypeStyle();
    });

    if (this.mode === MODES.TEMPLATE) {
      html.on("change", "input, select, color-picker, range-picker, textarea", () => this._scheduleLiveApply({ snapshot: true }));
      html.find(".tmac-sheet-export").on("click", (ev) => {
        ev.preventDefault();
        this._exportSheet();
      });
      html.find(".tmac-sheet-import").on("click", (ev) => {
        ev.preventDefault();
        this._importSheet();
      });
      html.find(".tmac-sheet-save-preset").on("click", (ev) => {
        ev.preventDefault();
        this._saveAsPreset();
      });
      html.find(".tmac-sheet-save-spawn").on("click", (ev) => {
        ev.preventDefault();
        this._saveAsSpawn();
      });
    }
  }

  async _applyTerrainTypeStyle() {
    const types = globalThis.terrainHeightTools?.getTerrainTypes?.() ?? [];
    if (!types.length) {
      ui.notifications?.warn("No Terrain Height Tools terrain types are configured.");
      return;
    }
    const options = types
      .map(entry => `<option value="${entry.id}">${foundry.utils.escapeHTML(entry.name ?? entry.id)}</option>`)
      .join("");
    const chosenId = await new Promise((resolve) => {
      new Dialog({
        title: "Copy Terrain Style",
        content: `<form><div class="form-group"><label>Terrain Type</label><select name="terrainType">${options}</select></div></form>`,
        buttons: {
          apply: { icon: '<i class="fa-solid fa-check"></i>', label: "Apply", callback: (html) => resolve(html.find('[name="terrainType"]').val()) },
          cancel: { icon: '<i class="fa-solid fa-xmark"></i>', label: "Cancel", callback: () => resolve(null) }
        },
        default: "apply",
        close: () => resolve(null)
      }).render(true);
    });
    if (!chosenId) return;
    const terrain = types.find(entry => entry.id === chosenId);
    if (!terrain) return;

    const state = this._formState;
    const copyPoint = (point, fallback) => point ? { x: point.x ?? 0, y: point.y ?? 0 } : fallback;
    state.lineType = terrain.lineType ?? state.lineType;
    state.lineWidth = terrain.lineWidth ?? state.lineWidth;
    state.lineColor = terrain.lineColor ?? state.lineColor;
    state.lineOpacity = terrain.lineOpacity ?? state.lineOpacity;
    state.lineDashSize = terrain.lineDashSize ?? state.lineDashSize;
    state.lineGapSize = terrain.lineGapSize ?? state.lineGapSize;
    state.lineColorAnimation = terrain.lineColorAnimation ? foundry.utils.deepClone(terrain.lineColorAnimation) : null;
    state.fillType = terrain.fillType ?? state.fillType;
    state.fillColor = terrain.fillColor ?? state.fillColor;
    state.fillOpacity = terrain.fillOpacity ?? state.fillOpacity;
    state.fillColorAnimation = terrain.fillColorAnimation ? foundry.utils.deepClone(terrain.fillColorAnimation) : null;
    state.fillTexture = terrain.fillTexture || state.fillTexture;
    state.fillTextureScale = copyPoint(terrain.fillTextureScale, state.fillTextureScale);
    state.fillTextureOffset = copyPoint(terrain.fillTextureOffset, state.fillTextureOffset);
    state.fillTextureOffsetAnimation = copyPoint(terrain.fillTextureOffsetAnimation, null);
    state.font = terrain.font ?? state.font;
    state.textSize = terrain.textSize ?? state.textSize;
    state.textColor = terrain.textColor ?? state.textColor;
    state.textOpacity = terrain.textOpacity ?? state.textOpacity;
    state.textStrokeThickness = terrain.textStrokeThickness ?? state.textStrokeThickness;
    state.textStrokeColor = terrain.textStrokeColor ?? state.textStrokeColor;
    state.textShadowAmount = terrain.textShadowAmount ?? state.textShadowAmount;
    state.textShadowColor = terrain.textShadowColor ?? state.textShadowColor;
    state.textShadowOpacity = terrain.textShadowOpacity ?? state.textShadowOpacity;
    state.useCustomRender = true;

    this.render();
    if (this.mode === MODES.TEMPLATE)
      this._scheduleLiveApply({ snapshot: true });
    ui.notifications?.info(`Copied the style of "${terrain.name ?? terrain.id}".`);
  }

  _buildEntryFromSheet() {
    const s = this._formState;
    const KEYS = [
      "useCustomRender", "radiusOffset",
      "lineType", "lineWidth", "lineColor", "lineOpacity",
      "lineDashSize", "lineGapSize", "lineDashOffsetAnimation", "lineColorAnimation",
      "fillType", "fillColor", "fillOpacity", "fillColorAnimation",
      "fillTexture", "fillTextureOffset", "fillTextureOffsetAnimation", "fillTextureScale", "fillTextureRotation", "fillTextureRotateWithTemplate",
      "fillTextureCentered", "fillTextureScaleWithSize", "fillTextureSourceColor", "aboveTokens",
      "centerLabel", "font", "textSize", "textColor", "textOpacity",
      "textStrokeThickness", "textStrokeColor", "textShadowAmount", "textShadowColor", "textShadowOpacity",
      "movementPenalty", "flatMovementPenalty", "elevationGated", "elevationRangeManual", "elevationRange", "innerRadius", "laLineOfSight", "actions",
      "tmfxPreset", "tmfxTint", "tmfxOpacity"
    ];
    const graphicsState = {};
    for (const k of KEYS) graphicsState[k] = s[k];
    if (graphicsState.tmfxPreset === TMFX_CUSTOM) graphicsState.tmfxPreset = TMFX_NONE;
    return { graphicsState };
  }

  async _saveAsPreset() {
    const { makeEntry, getLibrary, setLibrary } = await import("./template-library.mjs");
    const name = await this._promptName("Save as Preset", "New Preset");
    if (name === null) return;
    const entry = makeEntry({ name, icon: "fa-circle" });
    Object.assign(entry.graphicsState, this._buildEntryFromSheet().graphicsState);
    const lib = getLibrary();
    lib.push(entry);
    await setLibrary(lib);
    ui.notifications?.info(`Saved "${name}" to library presets.`);
  }

  async _saveAsSpawn() {
    const { getSpawnLibrary, setSpawnLibrary } = await import("./template-library.mjs");
    const s = this._formState;
    return new Promise((resolve) => {
      const tMap = { circle: "Blast", rect: "Blast", cone: "Cone", ray: "Line" };
      const t = tMap[s.t] ?? "Blast";
      const opts = ["Blast", "Burst", "Cone", "Line"].map(x => `<option value="${x}" ${x === t ? "selected" : ""}>${x}</option>`).join("");
      new Dialog({
        title: "Save as Library Template",
        content: `
          <form>
            <div class="form-group">
              <label>Name</label>
              <input type="text" name="name" value="${(s.entryName ?? "New Template")}">
            </div>
            <div class="form-group">
              <label>Shape</label>
              <select name="shape">${opts}</select>
            </div>
            <div class="form-group">
              <label>Size (grid units)</label>
              <input type="number" name="size" value="${s.distance ?? 1}" step="any" min="0">
            </div>
          </form>`,
        buttons: {
          save: {
            icon: '<i class="fa-solid fa-save"></i>',
            label: "Save",
            callback: async (html) => {
              const name = html.find('[name="name"]').val() || "New Template";
              const shape = html.find('[name="shape"]').val() || "Blast";
              const size = Number(html.find('[name="size"]').val()) || 1;
              const entry = {
                id: foundry.utils.randomID(),
                name,
                icon: "fa-circle",
                size,
                templateType: shape,
                graphicsState: this._buildEntryFromSheet().graphicsState
              };
              const lib = getSpawnLibrary();
              lib.push(entry);
              await setSpawnLibrary(lib);
              ui.notifications?.info(`Saved "${name}" to library templates.`);
              resolve();
            }
          },
          cancel: { icon: '<i class="fa-solid fa-xmark"></i>', label: "Cancel", callback: () => resolve() }
        },
        default: "save",
        close: () => resolve()
      }).render(true);
    });
  }

  _promptName(title, def) {
    return new Promise((resolve) => {
      new Dialog({
        title,
        content: `<form><div class="form-group"><label>Name</label><input type="text" name="name" value="${def}"></div></form>`,
        buttons: {
          save: { icon: '<i class="fa-solid fa-save"></i>', label: "Save", callback: (html) => resolve(html.find('[name="name"]').val() || def) },
          cancel: { icon: '<i class="fa-solid fa-xmark"></i>', label: "Cancel", callback: () => resolve(null) }
        },
        default: "save",
        close: () => resolve(null)
      }).render(true);
    });
  }

  _buildSheetPayload() {
    const doc = this.target;
    if (doc?.documentName !== "MeasuredTemplate") return null;
    return {
      schema: "templatemacro-sheet/1",
      borderColor: doc.borderColor,
      fillColor: doc.fillColor,
      texture: doc.texture,
      hidden: doc.hidden,
      flags: {
        templatemacro: doc.flags?.templatemacro ?? {},
        tokenmagic: doc.flags?.tokenmagic ?? null
      }
    };
  }

  _exportSheet() {
    const payload = this._buildSheetPayload();
    if (!payload) return;
    const json = JSON.stringify(payload, null, 2);
    const esc = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    new Dialog({
      title: "Export Template",
      content: `<form><textarea style="width:100%;height:300px;font-family:monospace;font-size:0.82em;" readonly>${esc(json)}</textarea></form>`,
      buttons: { close: { icon: '<i class="fa-solid fa-xmark"></i>', label: "Close" } },
      default: "close",
      render: (html) => html.find("textarea").focus().select()
    }, { width: 600, height: 420, resizable: true }).render(true);
  }

  _importSheet() {
    const doc = this.target;
    if (!doc) return;
    new Dialog({
      title: "Import Template",
      content: `<form><textarea style="width:100%;height:300px;font-family:monospace;font-size:0.82em;" placeholder="Paste JSON here..."></textarea></form>`,
      buttons: {
        import: {
          icon: '<i class="fa-solid fa-file-import"></i>',
          label: "Import",
          callback: async (html) => {
            const raw = html.find("textarea").val();
            let data;
            try { data = JSON.parse(raw); }
            catch (e) { ui.notifications?.error(`Invalid JSON: ${e.message}`); return; }
            if (!data || typeof data !== "object" || !data.flags?.templatemacro) {
              ui.notifications?.error("Not a template-macro sheet export.");
              return;
            }
            const update = {};
            if (data.borderColor) update.borderColor = data.borderColor;
            if (data.fillColor) update.fillColor = data.fillColor;
            if (typeof data.texture === "string") update.texture = data.texture;
            if (typeof data.hidden === "boolean") update.hidden = data.hidden;
            update["flags.templatemacro"] = data.flags.templatemacro;
            if (data.flags.tokenmagic) update["flags.tokenmagic"] = data.flags.tokenmagic;
            await doc.update(update);
            this._formState = this._initState();
            this.render();
            ui.notifications?.info("Template imported.");
          }
        },
        cancel: { icon: '<i class="fa-solid fa-xmark"></i>', label: "Cancel" }
      },
      default: "import"
    }, { width: 600, height: 420, resizable: true }).render(true);
  }

  _scheduleLiveApply({ snapshot = false } = {}) {
    if (this.mode !== MODES.TEMPLATE) return;
    if (this._livePending) clearTimeout(this._livePending);
    this._livePending = setTimeout(() => {
      this._livePending = null;
      if (snapshot && this.element) this._snapshot($(this.element));
      this._savePending = this._saveTemplate().catch(error => console.warn("templatemacro | live apply failed", error));
    }, 80);
  }

  async _preClose() {
    this._stopAnimTracker?.();
    if (this._livePending) { clearTimeout(this._livePending); this._livePending = null; }
    await this._savePending;
    if (this.mode === MODES.TEMPLATE && this._originalSnapshot && !this._saved) {
      try { await this._revertToSnapshot(); }
      catch (e) { console.warn("templatemacro | revert failed", e); }
    }
  }

  async _revertToSnapshot() {
    const snap = this._originalSnapshot;
    const doc = this.target;
    if (!snap || !doc) return;
    // only roll back graphics + flag state. transform fields (x/y/elevation/distance/etc.) belong to
    // drag/scale interactions and must not be reverted by closing the sheet.
    const update = {};
    for (const key of ["borderColor", "fillColor", "texture", "hidden"])
      if ((snap[key] ?? null) !== (doc._source[key] ?? null)) update[key] = snap[key];

    const snapFlags = snap.tmacFlags ?? {};
    const currentFlags = doc._source.flags?.[MODULE] ?? {};
    if (!foundry.utils.objectsEqual(snapFlags, currentFlags)) {
      update[`flags.${MODULE}`] = { ...snapFlags };
      for (const key of Object.keys(currentFlags))
        if (!(key in snapFlags)) update[`flags.${MODULE}.-=${key}`] = null;
    }

    const snapTmfx = snap.tokenmagicFlags;
    const currentTmfx = doc._source.flags?.tokenmagic ?? null;
    if (snapTmfx && !foundry.utils.objectsEqual(snapTmfx, currentTmfx ?? {})) {
      const snapData = snapTmfx.templateData ?? {};
      if (snapData.preset !== undefined || !snapTmfx.filters?.length) {
        update["flags.tokenmagic.templateData"] = { ...snapData, preset: snapData.preset ?? TMFX_NONE, tint: snapData.tint ?? "" };
      } else {
        update["flags.tokenmagic.filters"] = snapTmfx.filters;
        if (currentTmfx?.templateData?.preset !== undefined) update["flags.tokenmagic.templateData.-=preset"] = null;
        if (snapData.opacity !== currentTmfx?.templateData?.opacity)
          update["flags.tokenmagic.templateData.opacity"] = snapData.opacity ?? 1;
      }
    } else if (!snapTmfx && (currentTmfx?.filters?.length || (currentTmfx?.templateData?.preset ?? TMFX_NONE) !== TMFX_NONE)) {
      update["flags.tokenmagic.templateData.preset"] = TMFX_NONE;
    }

    if (!foundry.utils.isEmpty(update)) await doc.update(update);
  }

  _animKey(which) {
    return `${which}ColorAnimation`;
  }

  _mountAnimPreview(html, which) {
    const root = html.find(`.tmac-anim-preview[data-tmac-anim="${which}"]`);
    if (!root.length) return;
    const anim = this._formState[this._animKey(which)];
    if (!anim) return;
    this._selectedKfIdx ??= {};
    this._selectedKfIdx[which] ??= 0;
    if (this._selectedKfIdx[which] >= anim.keyframes.length) this._selectedKfIdx[which] = 0;
    this._renderAnimPreviewInto(root, which);
    this._attachAnimPreviewHandlers(root, which);
  }

  _renderAnimPreviewInto(root, which) {
    const anim = this._formState[this._animKey(which)];
    if (!anim) { root.empty(); return; }
    const sel = this._selectedKfIdx[which] ?? 0;
    const sorted = anim.keyframes.slice().sort((a, b) => a.position - b.position);
    const stops = sorted.map(k => {
      const c = typeof k.color === "number" ? k.color : hexToInt(k.color);
      return `${rgbaCss(c, k.alpha)} ${Math.round(k.position * 100)}%`;
    }).join(", ");

    const easingBtns = EASING_BUTTONS.map(b => `
      <button type="button" class="tmac-anim-ease-btn ${b.key === anim.easingFunc ? "active" : ""}"
              data-tmac-easing="${b.key}" title="${b.label}">
        <svg viewBox="-10 -10 120 120"><path d="${b.svg}"></path></svg>
      </button>`).join("");

    const thumbs = anim.keyframes.map((k, i) => {
      const c = typeof k.color === "number" ? k.color : hexToInt(k.color);
      return `<div class="tmac-anim-thumb ${i === sel ? "active" : ""}"
                   data-tmac-thumb="${i}"
                   style="left:${Math.round(k.position * 100)}%; background: ${rgbaCss(c, 1)};"></div>`;
    }).join("");

    const selKf = anim.keyframes[sel] ?? anim.keyframes[0];
    const selColor = typeof selKf?.color === "number" ? intToHex(selKf.color) : (selKf?.color ?? "#ff0000");

    root.html(`
      <div class="tmac-anim-controls">
        <input type="number" class="tmac-anim-duration" min="100" step="100" value="${anim.duration}">
        <span class="tmac-unit">ms</span>
        <div class="tmac-anim-easings">${easingBtns}</div>
      </div>
      <p class="hint">Click the bar to add a keyframe, right-click a thumb to delete, drag to reposition.</p>
      <div class="tmac-anim-track-wrap">
        <div class="tmac-anim-track" style="background: linear-gradient(to right, ${stops || "#888 0%"});"></div>
        <div class="tmac-anim-tracker"></div>
        ${thumbs}
      </div>
      <div class="tmac-anim-selected">
        <label>Pos</label>
        <input type="number" class="tmac-anim-sel-pos" min="0" max="100" step="1" value="${Math.round((selKf?.position ?? 0) * 100)}">
        <span class="tmac-unit">%</span>
        <label>Color</label>
        <color-picker class="tmac-anim-sel-color" value="${selColor}"></color-picker>
        <label>α</label>
        <input type="number" class="tmac-anim-sel-alpha" min="0" max="1" step="0.05" value="${selKf?.alpha ?? 1}">
      </div>
    `);
  }

  _attachAnimPreviewHandlers(root, which) {
    const refresh = () => this._renderAnimPreviewInto(root, which);
    const anim = () => this._formState[this._animKey(which)];

    root.on("input change", ".tmac-anim-duration", (ev) => {
      const v = Number(ev.currentTarget.value);
      if (Number.isFinite(v) && v >= 100) anim().duration = v;
    });

    root.on("click", ".tmac-anim-ease-btn", (ev) => {
      anim().easingFunc = ev.currentTarget.dataset.tmacEasing;
      refresh();
    });

    root.on("mousedown", ".tmac-anim-track", (ev) => {
      if (ev.button !== 0 || $(ev.target).hasClass("tmac-anim-thumb")) return;
      const rect = ev.currentTarget.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const sample = sampleColorAnimation(anim(), pos * anim().duration) ?? { color: 0xff0000, alpha: 1 };
      anim().keyframes.push({ color: sample.color, alpha: sample.alpha, position: pos });
      anim().keyframes.sort((a, b) => a.position - b.position);
      this._selectedKfIdx[which] = anim().keyframes.findIndex(k => k.position === pos);
      refresh();
      this._beginThumbDrag(root, which);
    });

    root.on("contextmenu", ".tmac-anim-thumb", (ev) => {
      ev.preventDefault();
      const idx = Number(ev.currentTarget.dataset.tmacThumb);
      if (anim().keyframes.length <= 1) return;
      anim().keyframes.splice(idx, 1);
      this._selectedKfIdx[which] = Math.min(this._selectedKfIdx[which] ?? 0, anim().keyframes.length - 1);
      refresh();
    });

    root.on("mousedown", ".tmac-anim-thumb", (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const idx = Number(ev.currentTarget.dataset.tmacThumb);
      this._selectedKfIdx[which] = idx;
      refresh();
      this._beginThumbDrag(root, which);
    });

    root.on("input change", ".tmac-anim-sel-pos", (ev) => {
      const kfs = anim().keyframes;
      const sel = kfs[this._selectedKfIdx[which]];
      if (!sel) return;
      const v = Math.max(0, Math.min(100, Number(ev.currentTarget.value))) / 100;
      sel.position = v;
      kfs.sort((a, b) => a.position - b.position);
      this._selectedKfIdx[which] = kfs.indexOf(sel);
      refresh();
    });

    root.on("change", ".tmac-anim-sel-color", (ev) => {
      const kf = anim().keyframes[this._selectedKfIdx[which]];
      if (kf) kf.color = ev.currentTarget.value;
      refresh();
    });

    root.on("input change", ".tmac-anim-sel-alpha", (ev) => {
      const kf = anim().keyframes[this._selectedKfIdx[which]];
      if (kf) kf.alpha = Math.max(0, Math.min(1, Number(ev.currentTarget.value)));
      refresh();
    });
  }

  _beginThumbDrag(root, which) {
    const trackEl = root.find(".tmac-anim-track")[0];
    if (!trackEl) return;
    const move = (e) => {
      const rect = trackEl.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const kfs = this._formState[this._animKey(which)].keyframes;
      const sel = kfs[this._selectedKfIdx[which]];
      if (!sel) return;
      sel.position = pos;
      kfs.sort((a, b) => a.position - b.position);
      this._selectedKfIdx[which] = kfs.indexOf(sel);
      this._renderAnimPreviewInto(root, which);
    };
    const up = () => {
      document.body.removeEventListener("pointermove", move);
      document.body.removeEventListener("pointerup", up);
    };
    document.body.addEventListener("pointermove", move);
    document.body.addEventListener("pointerup", up);
  }

  _startAnimTracker(html) {
    this._stopAnimTracker();
    const step = () => {
      if (!this.element?.length) { this._stopAnimTracker(); return; }
      const now = Date.now();
      for (const which of ["line", "fill"]) {
        const anim = this._formState[this._animKey(which)];
        if (!anim) continue;
        const tracker = html.find(`.tmac-anim-preview[data-tmac-anim="${which}"] .tmac-anim-tracker`)[0];
        if (!tracker) continue;
        const dur = Math.max(1, anim.duration);
        const ease = easingFunctions[anim.easingFunc] ?? easingFunctions.linear;
        const t = ease((now % dur) / dur);
        tracker.style.left = `${(t * 100).toFixed(2)}%`;
      }
      this._animFrameId = requestAnimationFrame(step);
    };
    this._animFrameId = requestAnimationFrame(step);
  }

  _stopAnimTracker() {
    if (this._animFrameId != null) {
      cancelAnimationFrame(this._animFrameId);
      this._animFrameId = null;
    }
  }

  _snapshot(html) {
    const fd = new FormDataExtended(html.find("form")[0] ?? html[0]).object;
    this._mergeFormData(foundry.utils.flattenObject(fd));
  }

  _mergeFormData(fd) {
    const s = this._formState;
    const num = (v, fallback) => (v === undefined || v === null || v === "") ? fallback : Number(v);
    const str = (v, fallback) => v ?? fallback;
    if (this.mode === MODES.TEMPLATE) {
      s.t = str(fd.t, s.t);
      s.x = num(fd.x, s.x);
      s.y = num(fd.y, s.y);
      s.elevation = num(fd.elevation, s.elevation);
      s.sort = num(fd.sort, s.sort);
      const shownDirection = Math.round((Number(s.direction) || 0) * 10) / 10;
      if (fd.direction !== undefined && fd.direction !== null && fd.direction !== "" && Number(fd.direction) !== shownDirection)
        s.direction = Number(fd.direction);
      s.angle = num(fd.angle, s.angle);
      s.distance = num(fd.distance, s.distance);
      s.width = num(fd.width, s.width);
      s.borderColorNative = str(fd.borderColorNative, s.borderColorNative);
      s.fillColorNative = str(fd.fillColorNative, s.fillColorNative);
      s.textureNative = str(fd.textureNative, s.textureNative);
      s.hidden = !!fd.hidden;
      s.attachedTokenId = str(fd.attachedTokenId, s.attachedTokenId);
    }
    if (this.mode === MODES.ENTRY) {
      s.entryName = str(fd.entryName, s.entryName);
      s.entryIcon = str(fd.entryIcon, s.entryIcon);
    }
    if (this.mode === MODES.TEMPLATE || this.mode === MODES.ENTRY) {
      s.tmfxPreset = str(fd.tmfxPreset, s.tmfxPreset);
      s.tmfxTint = str(fd.tmfxTint, s.tmfxTint);
      s.tmfxOpacity = num(fd.tmfxOpacity, s.tmfxOpacity);
    }
    if (fd.useCustomRender !== undefined) s.useCustomRender = !!fd.useCustomRender;
    s.radiusOffset = num(fd.radiusOffset, s.radiusOffset);
    s.lineType = num(fd.lineType, s.lineType);
    s.lineWidth = num(fd.lineWidth, s.lineWidth);
    s.lineColor = str(fd.lineColor, s.lineColor);
    s.lineOpacity = num(fd.lineOpacity, s.lineOpacity);
    s.lineDashSize = num(fd.lineDashSize, s.lineDashSize);
    s.lineGapSize = num(fd.lineGapSize, s.lineGapSize);
    s.lineDashOffsetAnimation = num(fd.lineDashOffsetAnimation, s.lineDashOffsetAnimation);
    s.fillType = num(fd.fillType, s.fillType);
    s.fillColor = str(fd.fillColor, s.fillColor);
    s.fillOpacity = num(fd.fillOpacity, s.fillOpacity);
    s.fillTexture = str(fd.fillTexture, s.fillTexture);
    s.fillTextureOffset = {
      x: num(fd.fillTextureOffsetX, s.fillTextureOffset.x),
      y: num(fd.fillTextureOffsetY, s.fillTextureOffset.y)
    };
    s.fillTextureScale = {
      x: num(fd.fillTextureScaleX, s.fillTextureScale.x),
      y: num(fd.fillTextureScaleY, s.fillTextureScale.y)
    };
    s.fillTextureRotation = num(fd.fillTextureRotation, s.fillTextureRotation);
    for (const key of ["fillTextureRotateWithTemplate", "fillTextureCentered", "aboveTokens", "fillTextureScaleWithSize", "fillTextureSourceColor"])
      if (fd[key] !== undefined) s[key] = !!fd[key];
    s.centerLabel = str(fd.centerLabel, s.centerLabel);
    s.font = str(fd.font, s.font);
    s.textSize = (fd.textSize === "" || fd.textSize === null || fd.textSize === undefined)
      ? null
      : num(fd.textSize, s.textSize);
    s.textColor = str(fd.textColor, s.textColor);
    s.textOpacity = num(fd.textOpacity, s.textOpacity);
    s.textStrokeThickness = num(fd.textStrokeThickness, s.textStrokeThickness);
    s.textStrokeColor = str(fd.textStrokeColor, s.textStrokeColor);
    s.textShadowAmount = num(fd.textShadowAmount, s.textShadowAmount);
    s.textShadowColor = str(fd.textShadowColor, s.textShadowColor);
    s.textShadowOpacity = num(fd.textShadowOpacity, s.textShadowOpacity);
    s.movementPenalty = num(fd.movementPenalty, s.movementPenalty);
    if (fd.flatMovementPenalty !== undefined) s.flatMovementPenalty = !!fd.flatMovementPenalty;
    if (fd.elevationGated !== undefined) s.elevationGated = !!fd.elevationGated;
    if (fd.elevationRangeManual !== undefined) {
      const manual = !!fd.elevationRangeManual;
      if (manual && !s.elevationRangeManual && !(Number(s.elevationRange) > 0)) s.elevationRange = s.distance;
      s.elevationRangeManual = manual;
    }
    s.elevationRange = num(fd.elevationRange, s.elevationRange);
    s.innerRadius = num(fd.innerRadius, s.innerRadius);
    if (fd.laLineOfSight !== undefined) s.laLineOfSight = !!fd.laLineOfSight;

    if (s.fillTextureOffsetAnimation) {
      s.fillTextureOffsetAnimation = {
        x: num(fd.fillTextureOffsetAnimationX, s.fillTextureOffsetAnimation.x),
        y: num(fd.fillTextureOffsetAnimationY, s.fillTextureOffsetAnimation.y)
      };
    }

    if (this.mode !== MODES.DEFAULTS) {
      for (let i = 0; i < (s.actions?.length ?? 0); i++) {
        const a = s.actions[i];
        a.trigger = str(fd[`action_${i}_trigger`], a.trigger);
        a.actionType = str(fd[`action_${i}_actionType`], a.actionType);
        a.targetFilter = str(fd[`action_${i}_targetFilter`], a.targetFilter ?? "ALL");
        if (fd[`action_${i}_asGM`] !== undefined) a.asGM = !!fd[`action_${i}_asGM`];
        a.code = str(fd[`action_${i}_code`], a.code);
        a.macroUuid = str(fd[`action_${i}_macroUuid`], a.macroUuid);
        a.effectName = str(fd[`action_${i}_effectName`], a.effectName);
        a.effectMode = str(fd[`action_${i}_effectMode`], a.effectMode);
      }
    }
  }

  // V2 form handler (registered via DEFAULT_OPTIONS.form.handler)
  static async _formHandler(_event, _form, formData) {
    this._mergeFormData(foundry.utils.flattenObject(formData.object));
    if (this.mode === MODES.TEMPLATE) { this._saved = true; return this._saveTemplate(); }
    if (this.mode === MODES.DEFAULTS) return this._saveDefaults();
    if (this.mode === MODES.PLACEMENT) return this._savePlacement();
    if (this.mode === MODES.ENTRY) return this._saveEntry();
  }

  async _saveEntry() {
    const s = this._formState;
    if (!this.target || typeof this.target !== "object") return;
    this.target.name = s.entryName;
    this.target.icon = s.entryIcon;
    this.target.graphicsState = this.target.graphicsState ?? {};
    const GRAPHICS_KEYS = [
      "useCustomRender", "radiusOffset",
      "lineType", "lineWidth", "lineColor", "lineOpacity",
      "lineDashSize", "lineGapSize", "lineDashOffsetAnimation", "lineColorAnimation",
      "fillType", "fillColor", "fillOpacity", "fillColorAnimation",
      "fillTexture", "fillTextureOffset", "fillTextureOffsetAnimation", "fillTextureScale", "fillTextureRotation", "fillTextureRotateWithTemplate",
      "fillTextureCentered", "fillTextureScaleWithSize", "fillTextureSourceColor", "aboveTokens",
      "centerLabel", "font", "textSize", "textColor", "textOpacity",
      "textStrokeThickness", "textStrokeColor", "textShadowAmount", "textShadowColor", "textShadowOpacity",
      "movementPenalty", "flatMovementPenalty", "elevationGated", "elevationRangeManual", "elevationRange", "innerRadius", "laLineOfSight", "actions",
      "tmfxPreset", "tmfxTint", "tmfxOpacity"
    ];
    for (const k of GRAPHICS_KEYS) this.target.graphicsState[k] = s[k];
    if (this.target.graphicsState.tmfxPreset === TMFX_CUSTOM) this.target.graphicsState.tmfxPreset = TMFX_NONE;
    this.onSubmit?.(this.target);
  }

  async _saveTemplate() {
    const s = this._formState;
    const t = this.target;
    // pick: if state matches what the form last showed or sent, the user didn't edit the field; trust current doc value
    const shown = this._shown ?? {};
    const sent = this._shownValues();
    const pick = (stateKey, docKey = stateKey) => (s[stateKey] === shown[stateKey]) ? t._source[docKey] : s[stateKey];
    const nativeUpdates = {};
    const nativeFields = [
      ["t"], ["x"], ["y"], ["elevation"], ["sort"], ["direction"], ["angle"], ["distance"], ["width"],
      ["borderColorNative", "borderColor"], ["fillColorNative", "fillColor"], ["textureNative", "texture"], ["hidden"]
    ];
    for (const [stateKey, docKey = stateKey] of nativeFields) {
      const value = pick(stateKey, docKey);
      if ((value ?? "") !== (t._source[docKey] ?? "")) nativeUpdates[docKey] = value;
    }
    const flagUpdates = {
      attachedTokenId: s.attachedTokenId || null,
      useCustomRender: s.useCustomRender,
      radiusOffset: s.radiusOffset,
      lineType: s.lineType,
      lineWidth: s.lineWidth,
      lineColor: s.lineColor,
      lineOpacity: s.lineOpacity,
      lineDashSize: s.lineDashSize,
      lineGapSize: s.lineGapSize,
      lineDashOffsetAnimation: s.lineDashOffsetAnimation,
      lineColorAnimation: s.lineColorAnimation,
      fillType: s.fillType,
      fillColor: s.fillColor,
      fillOpacity: s.fillOpacity,
      fillColorAnimation: s.fillColorAnimation,
      fillTexture: s.fillTexture,
      fillTextureOffset: s.fillTextureOffset,
      fillTextureOffsetAnimation: s.fillTextureOffsetAnimation,
      fillTextureScale: s.fillTextureScale,
      fillTextureRotation: s.fillTextureRotation,
      fillTextureRotateWithTemplate: s.fillTextureRotateWithTemplate,
      fillTextureCentered: s.fillTextureCentered,
      fillTextureScaleWithSize: s.fillTextureScaleWithSize,
      fillTextureSourceColor: s.fillTextureSourceColor,
      aboveTokens: s.aboveTokens,
      centerLabel: s.centerLabel,
      font: s.font,
      textSize: s.textSize,
      textColor: s.textColor,
      textOpacity: s.textOpacity,
      textStrokeThickness: s.textStrokeThickness,
      textStrokeColor: s.textStrokeColor,
      textShadowAmount: s.textShadowAmount,
      textShadowColor: s.textShadowColor,
      textShadowOpacity: s.textShadowOpacity,
      schemaVersion: 2
    };
    const update = { ...nativeUpdates };
    for (const [k, v] of Object.entries(flagUpdates)) update[`flags.${MODULE}.${k}`] = v;
    update[`flags.${MODULE}.actions`] = s.actions ?? [];
    if (s.elevationGated) {
      update[`flags.${MODULE}.elevationGated`] = true;
      if (s.elevationRangeManual) {
        update[`flags.${MODULE}.elevationRangeManual`] = true;
        update[`flags.${MODULE}.elevationRange`] = s.elevationRange ?? 0;
      } else {
        update[`flags.${MODULE}.-=elevationRangeManual`] = null;
        update[`flags.${MODULE}.-=elevationRange`] = null;
      }
    } else {
      update[`flags.${MODULE}.-=elevationGated`] = null;
      update[`flags.${MODULE}.-=elevationRangeManual`] = null;
      update[`flags.${MODULE}.-=elevationRange`] = null;
    }
    if ((s.innerRadius ?? 0) > 0) update[`flags.${MODULE}.innerRadius`] = s.innerRadius;
    else update[`flags.${MODULE}.-=innerRadius`] = null;
    update[`flags.${MODULE}.laLineOfSight`] = s.laLineOfSight !== false;
    // drop legacy per-trigger commands so they don't double-fire alongside the actions list
    for (const trig of TRIGGERS) {
      if (trig === "never") continue;
      update[`flags.${MODULE}.-=${trig}`] = null;
    }
    if ((s.movementPenalty ?? 0) !== 0) {
      update[`flags.${MODULE}.movementPenalty`] = s.movementPenalty;
      update[`flags.${MODULE}.flatMovementPenalty`] = s.flatMovementPenalty;
    } else {
      update[`flags.${MODULE}.-=movementPenalty`] = null;
      update[`flags.${MODULE}.-=flatMovementPenalty`] = null;
    }
    if (isTmfxActive()) this._addTmfxUpdate(update);
    // suppress auto-render: we wrote this update from the sheet, no need for Foundry to rerender us
    await this.target.update(update, { render: false });
    this._shown = sent;
  }

  _addTmfxUpdate(update) {
    const state = this._formState;
    const doc = this.target;
    const shown = this._shown ?? {};
    const before = readTmfxEffect(doc);
    const preset = state.tmfxPreset ?? TMFX_NONE;
    const pickedPreset = preset !== shown.tmfxPreset && preset !== before.preset && preset !== TMFX_CUSTOM;
    if (pickedPreset) update["flags.tokenmagic.templateData.preset"] = preset;
    const tint = state.tmfxTint || "";
    if (tint !== (shown.tmfxTint || "") && tint !== before.tint) update["flags.tokenmagic.templateData.tint"] = tint;
    update[`flags.${MODULE}.tmfxOpacity`] = state.tmfxOpacity;
    const hasEffect = (pickedPreset ? preset : before.preset) !== TMFX_NONE;
    const opacity = state.useCustomRender && !hasEffect ? 0 : state.tmfxOpacity;
    if (opacity !== doc.flags?.tokenmagic?.templateData?.opacity) update["flags.tokenmagic.templateData.opacity"] = opacity;
    if (!pickedPreset) return;
    const currentTexture = update.texture ?? doc._source.texture ?? "";
    const isTmfxTexture = currentTexture.startsWith(TMFX_TEXTURE_DIR);
    const presetTexture = tmfxPresetTexture(preset);
    let texture = currentTexture;
    if (presetTexture && (!currentTexture || isTmfxTexture)) texture = presetTexture;
    else if (preset === TMFX_NONE && isTmfxTexture) texture = "";
    if (texture === currentTexture) return;
    update.texture = texture;
    state.textureNative = texture;
    const field = this.element?.querySelector?.('[name="textureNative"]');
    if (field) field.value = texture;
  }

  async _saveDefaults() {
    const s = this._formState;
    const set = async (field, value) => {
      const key = settingKey(this.zoneType, field.charAt(0).toUpperCase() + field.slice(1));
      try { await game.settings.set(MODULE, key, value); } catch { /* unregistered */ }
    };
    for (const [field, value] of Object.entries(s)) {
      if (field === "macros") continue;
      await set(field, value);
    }
  }

  async _savePlacement() {
    if (typeof this.target === "object" && this.target !== null) {
      const s = this._formState;
      for (const [k, v] of Object.entries(s)) {
        if (k === "macros") continue;
        this.target[k] = v;
      }
    }
    this.onSubmit?.(this._formState);
  }
}

export function openTemplateGraphicsConfig(templateDoc) {
  new TemplatemacroGraphicsConfig({ mode: MODES.TEMPLATE, target: templateDoc }).render(true);
}

export function openDefaultsGraphicsConfig(zoneType) {
  new TemplatemacroGraphicsConfig({ mode: MODES.DEFAULTS, zoneType }).render(true);
}

export function openPlacementGraphicsConfig(zoneType, state, onSubmit) {
  new TemplatemacroGraphicsConfig({ mode: MODES.PLACEMENT, zoneType, target: state, onSubmit }).render(true);
}

export function openEntryGraphicsConfig(entry, onSubmit) {
  new TemplatemacroGraphicsConfig({ mode: MODES.ENTRY, target: entry, onSubmit }).render(true);
}
