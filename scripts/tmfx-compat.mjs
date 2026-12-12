import { MODULE } from "./constants.mjs";

export const TMFX_NONE = "NOFX";
export const TMFX_CUSTOM = "__custom__";
export const TMFX_TEXTURE_DIR = "modules/tokenmagic/fx/assets/templates/";

export function isTmfxActive()
{
    return !!game.modules.get("tokenmagic")?.active;
}

export function tmfxPresetNames()
{
    if (!isTmfxActive())
        return [];
    const presets = window.TokenMagic?.getPresets?.("tmfx-template") ?? [];
    return presets.map(preset => preset?.name).filter(Boolean).sort((left, right) => left.localeCompare(right));
}

export function tmfxPresetTexture(presetName)
{
    if (!presetName || presetName === TMFX_NONE || presetName === TMFX_CUSTOM)
        return null;
    return window.TokenMagic?._getPresetTemplateDefaultTexture?.(presetName) ?? null;
}

export function tmfxHasEffect(templateDoc)
{
    return isTmfxActive() && (templateDoc?.flags?.tokenmagic?.filters?.length ?? 0) > 0;
}

export function readTmfxEffect(templateDoc)
{
    const tokenmagic = templateDoc?.flags?.tokenmagic ?? {};
    const data = tokenmagic.templateData ?? {};
    const filters = Array.isArray(tokenmagic.filters) ? tokenmagic.filters : [];
    let preset = data.preset ?? TMFX_NONE;
    let customCount = 0;
    if (filters.length)
    {
        const first = filters[0]?.tmFilters?.tmFilterId;
        if (first && tmfxPresetNames().includes(first))
            preset = first;
        else
        {
            preset = TMFX_CUSTOM;
            customCount = filters.length;
        }
    }
    const tint = typeof data.tint === "number" ? Color.from(data.tint).css : (data.tint ?? "");
    const stored = templateDoc?.flags?.[MODULE]?.tmfxOpacity;
    const opacity = typeof stored === "number" ? stored : (data.opacity > 0 ? data.opacity : 1);
    return { preset, customCount, tint, opacity };
}

export function tmfxTemplateAlpha(templateDoc)
{
    if (!isTmfxActive())
        return 1;
    const chosen = templateDoc?.flags?.[MODULE]?.tmfxOpacity;
    if (typeof chosen === "number")
        return chosen;
    const opacity = templateDoc?.flags?.tokenmagic?.templateData?.opacity;
    return opacity > 0 ? opacity : 1;
}

export function tmfxPresetExists(presetName)
{
    return presetName !== TMFX_NONE && presetName !== TMFX_CUSTOM && tmfxPresetNames().includes(presetName);
}

export function wrapMethod(path, fn)
{
    if (game.modules.get("lib-wrapper")?.active)
    {
        libWrapper.register(MODULE, path, fn, "WRAPPER");
        return;
    }
    const parts = path.split(".");
    const method = parts.pop();
    const owner = foundry.utils.getProperty(globalThis, parts.join("."));
    const original = owner[method];
    owner[method] = function (...args)
    {
        return fn.call(this, original.bind(this), ...args);
    };
}

function _addHoverAlias()
{
    const proto = foundry.canvas.placeables.MeasuredTemplate.prototype;
    if (Object.getOwnPropertyDescriptor(proto, "_hover"))
        return;
    Object.defineProperty(proto, "_hover", {
        configurable: true,
        get() { return this.hover; },
        set(_value) { }
    });
}

function _keepTint(templateDoc, changes)
{
    const pickedPreset = foundry.utils.getProperty(changes, "flags.tokenmagic.templateData.preset");
    const reshaped = "direction" in changes || "angle" in changes || "t" in changes;
    if (!reshaped && pickedPreset === undefined)
        return;
    if (pickedPreset === TMFX_NONE)
        return;
    if (pickedPreset === undefined && !templateDoc.flags?.tokenmagic?.filters?.length)
        return;
    if (foundry.utils.hasProperty(changes, "flags.tokenmagic.templateData.tint"))
        return;
    const tint = templateDoc.flags?.tokenmagic?.templateData?.tint;
    if (tint === null || tint === undefined || tint === "")
        return;
    foundry.utils.setProperty(changes, "flags.tokenmagic.templateData.tint", tint);
}

function _dropEditorOnDetachedSheets(app, controls)
{
    if (!app?.options?.classes?.includes("tmac-graphics-config") || !app.mode || app.mode === "template")
        return;
    const index = controls.findIndex(control => control?.icon === "fa-solid fa-fire");
    if (index >= 0)
        controls.splice(index, 1);
}

export function registerTmfxCompat()
{
    if (!isTmfxActive())
        return;
    _addHoverAlias();
    wrapMethod("foundry.documents.MeasuredTemplateDocument.prototype._preUpdate", function (wrapped, changes, options, user)
    {
        _keepTint(this, changes);
        return wrapped(changes, options, user);
    });
    Hooks.once("ready", () => Hooks.on("getHeaderControlsDocumentSheetV2", _dropEditorOnDetachedSheets));
}
