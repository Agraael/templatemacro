import { LINE_TYPES } from "./constants.mjs";
import { sampleColorAnimation } from "./color-animation.mjs";
import { drawDashedPolygon } from "./drawing.mjs";
import { cellOccludedByTerrain, getTemplateElevationBand, isTemplateElevationGated } from "./elevation-cull.mjs";
import { isTmfxActive, tmfxHasEffect, tmfxTemplateAlpha } from "./tmfx-compat.mjs";

function _terrainCullFilterFor(templateDoc)
{
    if (!isTemplateElevationGated(templateDoc) || !globalThis.terrainHeightTools)
        return null;
    const { base, range } = getTemplateElevationBand(templateDoc);
    return (cx, cy) => !cellOccludedByTerrain(cx, cy, base, range);
}

function _innerCircleShape(templateDoc)
{
    if (templateDoc?.t !== "circle")
        return null;
    const inner = Number(templateDoc.getFlag?.(MODULE, "innerRadius") ?? 0);
    if (inner <= 0)
        return null;
    return new PIXI.Polygon(canvas.grid.getCircle({ x: 0, y: 0 }, inner));
}

function _innerCircleFilterFor(templateDoc)
{
    const shape = _innerCircleShape(templateDoc);
    if (!shape)
        return null;
    const ox = templateDoc.x;
    const oy = templateDoc.y;
    // mirror Foundry's outer-circle 9-sample inclusion so the hole sizes the same way the outer does
    return (cx, cy) =>
    {
        for (let dx = -0.5; dx <= 0.5; dx += 0.5)
        {
            for (let dy = -0.5; dy <= 0.5; dy += 0.5)
            {
                if (shape.contains(cx - ox + dx, cy - oy + dy))
                    return false;
            }
        }
        return true;
    };
}

function _composeFilters(...filters)
{
    const live = filters.filter(Boolean);
    if (!live.length)
        return null;
    return (cx, cy) => live.every(f => f(cx, cy));
}

function _cellFilterFor(templateDoc)
{
    return _composeFilters(_terrainCullFilterFor(templateDoc), _innerCircleFilterFor(templateDoc));
}

// templates with the same non-empty label and matching visual fingerprint merge:
// their cells render once each, their shared edges suppress, joined as a single zone.
function _mergeFingerprint(doc)
{
    const label = doc.getFlag?.("templatemacro", "centerLabel") ?? "";
    if (!label)
        return null;
    // A centered texture is drawn once per template, so merged cells would each keep their own copy.
    if (doc.getFlag?.("templatemacro", "fillTextureCentered"))
        return null;
    const flag = (k, fb) => doc.getFlag?.("templatemacro", k) ?? fb;
    return JSON.stringify({
        label,
        lineType: flag("lineType", 1),
        lineColor: flag("lineColor", doc.borderColor),
        lineWidth: flag("lineWidth", 2),
        lineOpacity: flag("lineOpacity", 0.5),
        lineDashSize: flag("lineDashSize", 15),
        lineGapSize: flag("lineGapSize", 10),
        radiusOffset: flag("radiusOffset", 0),
        fillType: flag("fillType", 1),
        fillColor: flag("fillColor", doc.fillColor),
        fillOpacity: flag("fillOpacity", 0.25),
        fillTexture: flag("fillTexture", "")
    });
}

function _cellKey(cx, cy)
{
    return `${Math.round(cx * 10)},${Math.round(cy * 10)}`;
}

// returns the set of cell keys "owned by another template" earlier in id order for the same group.
// drawing routines skip those cells (so each cell renders once per group), and edge counts include them.
function _refreshMergeSiblings(doc)
{
    const fp = _mergeFingerprint(doc);
    if (!fp)
        return;
    const all = canvas.templates?.placeables ?? [];
    for (const t of all)
    {
        if (!t?.document || t.document.id === doc.id)
            continue;
        if (_mergeFingerprint(t.document) === fp)
            t.refresh?.();
    }
}

function _groupOwnership(template)
{
    const fp = _mergeFingerprint(template.document);
    if (!fp)
        return { skipKeys: null, unionCellShapes: null };
    const all = canvas.templates?.placeables ?? [];
    const siblings = all.filter(t => t !== template && t?.document && _mergeFingerprint(t.document) === fp);
    if (!siblings.length)
        return { skipKeys: null, unionCellShapes: null };
    const myId = template.document.id ?? "";
    const skipKeys = new Set();
    const grid = canvas.grid;
    // build the deduped union of group cells; each physical cell appears once
    const unionMap = new Map();
    const addCells = (t, isEarlier) =>
    {
        if (!t?.shape)
            return;
        let positions = [];
        try { positions = t._getGridHighlightPositions?.() ?? []; }
        catch { return; }
        const keep = _cellFilterFor(t.document);
        for (const { x, y } of positions)
        {
            const cx = x + (grid.sizeX / 2);
            const cy = y + (grid.sizeY / 2);
            if (keep && !keep(cx, cy))
                continue;
            const key = _cellKey(cx, cy);
            if (isEarlier)
                skipKeys.add(key);
            if (!unionMap.has(key))
            {
                const points = grid.getShape();
                for (const p of points) { p.x += cx; p.y += cy; }
                unionMap.set(key, { points });
            }
        }
    };
    for (const sib of siblings)
        addCells(sib, (sib.document.id ?? "") < myId);
    addCells(template, false);
    return { skipKeys, unionCellShapes: [...unionMap.values()] };
}

const MODULE = "templatemacro";
export const DEFAULT_PATTERN_TEXTURE = "modules/templatemacro/textures/hatching.png";
export const FILL_TYPES = { NONE: 0, SOLID: 1, PATTERN: 2 };

const textureCache = new Map();
const animationState = new Map();

// Labels sit under the TemplateLayer objects container: above both fill targets, below control icons.

const centerLabelObjects = new Map();
let _tmLabelLayer = null;

function _ensureLabelLayer()
{
    const parent = canvas.templates ?? canvas.interface.grid;
    if (!_tmLabelLayer || _tmLabelLayer.destroyed)
    {
        _tmLabelLayer = new PIXI.Container();
        _tmLabelLayer.eventMode = "none";
    }
    const objects = parent.objects;
    const seat = objects?.parent === parent ? parent.getChildIndex(objects) : parent.children.length;
    const at = _tmLabelLayer.parent === parent ? parent.getChildIndex(_tmLabelLayer) : -1;
    if (at < 0 || at > seat)
        parent.addChildAt(_tmLabelLayer, seat);
    return _tmLabelLayer;
}

// Skew/scale that cancels the iso stage so a label reads flat (null when unskewed). Gated on LA's iso.moduleLabels.
function _isoLabelSkew()
{
    const st = canvas.app?.stage;
    if (!st || (st.rotation === 0 && st.skew.x === 0 && st.skew.y === 0))
        return null;
    try
    {
        if (game.modules.get("lancer-automations") && !game.settings.get("lancer-automations", "iso.moduleLabels"))
            return null;
    }
    catch { /* setting not registered */ }
    const t = new PIXI.Transform();
    t.rotation = st.rotation;
    t.skew.set(st.skew.x, st.skew.y);
    t.updateLocalTransform();
    const m = t.localTransform.clone().invert();
    return {
        skewX: -Math.atan2(-m.c, m.d),
        skewY: Math.atan2(m.b, m.a),
        scaleX: Math.hypot(m.a, m.b),
        scaleY: Math.hypot(m.c, m.d),
    };
}

export function refreshCenterLabel(template)
{
    return _refreshCenterLabel(template);
}

export function getCenterLabelStyle(templateDoc)
{
    const flag = (key, fallback) => templateDoc.getFlag(MODULE, key) ?? fallback;
    const gridScale = visualGridScale();
    const size = flag("textSize", null) ?? game.settings.get(MODULE, "centerLabelSize") ?? 12;
    const color = flag("textColor", "#ffffff");
    const autoContrast = Color.from(color).hsv[2] > 0.6 ? "#000000" : "#ffffff";
    return {
        fontFamily: flag("font", "") || "Arial",
        fontSize: size * gridScale,
        fill: color,
        alpha: flag("textOpacity", 1),
        strokeThickness: flag("textStrokeThickness", 4) * gridScale,
        stroke: flag("textStrokeColor", "") || autoContrast,
        shadowAmount: flag("textShadowAmount", 0) * gridScale,
        shadowColor: flag("textShadowColor", "") || autoContrast,
        shadowOpacity: flag("textShadowOpacity", 1)
    };
}

function _refreshCenterLabel(template)
{
    const ownLabel = template.document.getFlag(MODULE, "centerLabel") ?? "";
    const useCustom = shouldUseCustomRender(template.document);
    const fallback = game.settings.get(MODULE, "defaultCenterLabel") ?? "";
    // Default label only applies to Advanced-Mode templates; everything else stays blank when empty.
    const baseLabel = ownLabel || (useCustom ? fallback : "");
    // const elev = template.document.elevation ?? 0;
    // const elevSuffix = (baseLabel && elev !== 0) ? ` ${elev > 0 ? "↑" : "↓"}${Math.abs(elev)}` : "";
    const elevSuffix = "";
    const gated = !!template.document.getFlag(MODULE, "elevationGated");
    const manual = !!template.document.getFlag(MODULE, "elevationRangeManual");
    const heightVal = gated
      ? (manual ? (template.document.getFlag(MODULE, "elevationRange") ?? 0) : Math.floor(template.document.distance ?? 0))
      : 0;
    const heightSuffix = (baseLabel && gated && heightVal > 0) ? ` ↕${heightVal}` : "";
    const label = baseLabel ? `${baseLabel}${elevSuffix}${heightSuffix}` : "";
    const labelStyleConfig = getCenterLabelStyle(template.document);

    if (!label)
    {
        if (template._tmCenterLabel)
        {
            template._tmCenterLabel.parent?.removeChild(template._tmCenterLabel);
            template._tmCenterLabel.destroy();
            template._tmCenterLabel = null;
            centerLabelObjects.delete(template.id);
        }
        return;
    }

    if (!template._tmCenterLabel)
    {
        const style = new PIXI.TextStyle({
            fontFamily: labelStyleConfig.fontFamily,
            fontSize: labelStyleConfig.fontSize,
            fontWeight: "bold",
            fill: labelStyleConfig.fill,
            stroke: labelStyleConfig.stroke,
            strokeThickness: labelStyleConfig.strokeThickness,
            align: "center",
            dropShadow: labelStyleConfig.shadowAmount > 0
        });
        template._tmCenterLabel = new PreciseText("", style);
        template._tmCenterLabel.anchor.set(0.5, 0.5);
        _ensureLabelLayer().addChild(template._tmCenterLabel);
        centerLabelObjects.set(template.id, template._tmCenterLabel);
        // drag-preview teardown does not fire deleteMeasuredTemplate
        template.once("destroyed", () =>
        {
            const text = template._tmCenterLabel;
            if (text && !text.destroyed)
            {
                text.parent?.removeChild(text);
                text.destroy();
            }
            template._tmCenterLabel = null;
            centerLabelObjects.delete(template.id);
            if (template._original?._tmCenterLabel)
            {
                template._original._tmCenterLabel.visible = true;
            }
        });
    }

    template._tmCenterLabel.style.fontFamily = labelStyleConfig.fontFamily;
    template._tmCenterLabel.style.fontSize = labelStyleConfig.fontSize;
    template._tmCenterLabel.style.fill = labelStyleConfig.fill;
    template._tmCenterLabel.style.stroke = labelStyleConfig.stroke;
    template._tmCenterLabel.style.strokeThickness = labelStyleConfig.strokeThickness;
    template._tmCenterLabel.style.dropShadow = labelStyleConfig.shadowAmount > 0;
    template._tmCenterLabel.style.dropShadowBlur = labelStyleConfig.shadowAmount;
    template._tmCenterLabel.style.dropShadowColor = labelStyleConfig.shadowColor;
    template._tmCenterLabel.style.dropShadowAlpha = labelStyleConfig.shadowOpacity;
    template._tmCenterLabel.alpha = labelStyleConfig.alpha;
    template._tmCenterLabel.text = label;
    const iso = _isoLabelSkew();
    template._tmCenterLabel.rotation = 0;
    template._tmCenterLabel.skew.set(iso?.skewX ?? 0, iso?.skewY ?? 0);
    template._tmCenterLabel.scale.set(iso?.scaleX ?? 1, iso?.scaleY ?? 1);
    const iconVisible = !!template.controlIcon?.visible;
    const iconSize = template.controlIcon?.size ?? 0;
    if (iconVisible)
    {
        template._tmCenterLabel.anchor.set(0.5, 0);
        template._tmCenterLabel.position.set(template.document.x, template.document.y + (iconSize / 2) + 10);
    }
    else
    {
        template._tmCenterLabel.anchor.set(0.5, 0.5);
        template._tmCenterLabel.position.set(template.document.x, template.document.y);
    }
    // hide the original's label while a drag clone is showing
    if (template._original?._tmCenterLabel)
    {
        template._original._tmCenterLabel.visible = false;
    }
}

function startAnimation(template)
{
    if (animationState.has(template.id))
        return;
    const state = {
        offset: { x: 0, y: 0 },
        pulseTime: 0,
        tickBound: (dt) => animationTick(template, dt)
    };
    animationState.set(template.id, state);
    canvas.app.ticker.add(state.tickBound);
}

function stopAnimation(template)
{
    const state = animationState.get(template.id);
    if (!state)
        return;
    canvas.app.ticker.remove(state.tickBound);
    animationState.delete(template.id);
}

function animationTick(template, dt)
{
    const doc = template.document;
    if (!doc || template.destroyed || !shouldUseCustomRender(doc))
    {
        stopAnimation(template);
        return;
    }

    const config = getPatternFillConfig(doc);
    const hasAnyAnim = config.fillAnimation || config.fillPulse
    || !!config.lineColorAnimation || !!config.fillColorAnimation
    || (!!config.fillTextureOffsetAnimation && !config.fillTextureCentered) || config.lineDashOffsetAnimation !== 0;
    if (!hasAnyAnim)
    {
        stopAnimation(template);
        return;
    }

    const state = animationState.get(template.id);
    if (!state)
        return;

    if (config.fillAnimation)
    {
        const speed = config.fillAnimationSpeed;
        const angle = config.fillAnimationAngle * (Math.PI / 180);
        state.offset.x += Math.cos(angle) * speed * dt;
        state.offset.y += Math.sin(angle) * speed * dt;
    }
    if (config.fillTextureOffsetAnimation)
    {
        state.offset.x += (config.fillTextureOffsetAnimation.x ?? 0) * dt / 60;
        state.offset.y += (config.fillTextureOffsetAnimation.y ?? 0) * dt / 60;
    }

    if (config.fillPulse)
    {
        const pulseSpeed = config.fillPulseSpeed ?? 1;
        state.pulseTime += pulseSpeed * dt * 0.1;
    }

    if (config.lineDashOffsetAnimation !== 0)
    {
        state.dashOffset = (state.dashOffset ?? 0) + config.lineDashOffsetAnimation * dt / 60;
    }

    highlightGridWithPattern(template);
}

function getDashOffset(templateId)
{
    return animationState.get(templateId)?.dashOffset ?? 0;
}

function getAnimationOffset(templateId)
{
    return animationState.get(templateId)?.offset ?? { x: 0, y: 0 };
}

function getPulsedFillOpacity(templateId, baseOpacity)
{
    const state = animationState.get(templateId);
    if (!state)
        return baseOpacity;

    const sinVal = (Math.sin(state.pulseTime) + 1) / 2;
    return 0.2 + (sinVal * (baseOpacity - 0.2));
}

async function preloadTextures()
{
    if (!DEFAULT_PATTERN_TEXTURE || DEFAULT_PATTERN_TEXTURE.trim() === "")
        return;
    try
    {
        const tex = await loadTexture(DEFAULT_PATTERN_TEXTURE);
        if (tex)
            textureCache.set(DEFAULT_PATTERN_TEXTURE, tex);
    }
    catch (e)
    {
        console.warn(`${MODULE}|Failed to preload pattern texture:`, e);
    }
}

export function shouldUsePatternFill(templateDoc)
{
    return templateDoc.getFlag(MODULE, "fillType") == FILL_TYPES.PATTERN;
}

export function shouldUseCustomRender(templateDoc)
{
    const explicit = templateDoc.getFlag(MODULE, "useCustomRender");
    if (explicit === true)
        return true;
    if (explicit === false)
        return false;
    // unset on legacy templates: infer from features
    const c = getPatternFillConfig(templateDoc);
    return c.fillType === FILL_TYPES.PATTERN
    || c.lineType === LINE_TYPES.DASHED
    || c.lineType === LINE_TYPES.NONE
    || !!c.lineColorAnimation
    || !!c.fillColorAnimation
    || !!c.fillTextureOffsetAnimation
    || !!c.fillAnimation
    || !!c.fillPulse;
}

export function visualGridScale()
{
    return game.settings.get(MODULE, "scaleVisualsToGrid")
        ? canvas.grid.size / 100
        : 1;
}

export function getPatternFillConfig(templateDoc)
{
    const flag = (k, fb) => templateDoc.getFlag(MODULE, k) ?? fb;
    const legacyFillSize = templateDoc.getFlag(MODULE, "fillSize");
    const fallbackScale = legacyFillSize != null ? { x: legacyFillSize * 100, y: legacyFillSize * 100 } : { x: 100, y: 100 };
    const gridScale = visualGridScale();
    const scalePoint = (point) => point && { x: (point.x ?? 0) * gridScale, y: (point.y ?? 0) * gridScale };
    return {
        fillType: flag("fillType", FILL_TYPES.SOLID),
        fillTexture: flag("fillTexture", DEFAULT_PATTERN_TEXTURE),
        fillTextureScale: scalePoint(flag("fillTextureScale", fallbackScale)),
        fillTextureRotation: (Number(flag("fillTextureRotation", 0)) || 0)
            + (flag("fillTextureRotateWithTemplate", false) ? (templateDoc.direction ?? 0) : 0),
        fillTextureRotateWithTemplate: !!flag("fillTextureRotateWithTemplate", false),
        fillTextureOffset: scalePoint(flag("fillTextureOffset", { x: 0, y: 0 })),
        fillTextureOffsetAnimation: flag("fillTextureOffsetAnimation", null),
        fillTextureCentered: !!flag("fillTextureCentered", false),
        fillTextureScaleWithSize: !!flag("fillTextureScaleWithSize", false),
        fillTextureSourceColor: !!flag("fillTextureSourceColor", false),
        fillColor: flag("fillColor", templateDoc.fillColor ?? "#000000"),
        fillOpacity: flag("fillOpacity", 0.25),
        fillColorAnimation: flag("fillColorAnimation", null),
        borderOpacity: flag("borderOpacity", 0.5),
        lineType: flag("lineType", LINE_TYPES.SOLID),
        lineWidth: flag("lineWidth", 2) * gridScale,
        lineColor: flag("lineColor", templateDoc.borderColor ?? "#000000"),
        lineOpacity: flag("lineOpacity", flag("borderOpacity", 0.5)),
        lineDashSize: flag("lineDashSize", 15) * gridScale,
        lineGapSize: flag("lineGapSize", 10) * gridScale,
        lineDashOffsetAnimation: flag("lineDashOffsetAnimation", 0),
        lineColorAnimation: flag("lineColorAnimation", null),
        radiusOffset: (Number(flag("radiusOffset", 0)) || 0) * gridScale,
        // legacy
        fillAnimation: flag("fillAnimation", false),
        fillAnimationSpeed: flag("fillAnimationSpeed", 0.5),
        fillAnimationAngle: flag("fillAnimationAngle", 0),
        fillPulse: flag("fillPulse", false),
        fillPulseSpeed: flag("fillPulseSpeed", 1)
    };
}

function sampleEffectiveColors(config)
{
    const now = performance.now();
    let lineColorHex = config.lineColor;
    let lineAlpha = config.lineOpacity;
    let fillColorHex = config.fillColor;
    let fillAlpha = config.fillOpacity;
    if (config.lineColorAnimation)
    {
        const s = sampleColorAnimation(config.lineColorAnimation, now);
        if (s) { lineColorHex = `#${s.color.toString(16).padStart(6, "0")}`; lineAlpha = s.alpha; }
    }
    if (config.fillColorAnimation)
    {
        const s = sampleColorAnimation(config.fillColorAnimation, now);
        if (s) { fillColorHex = `#${s.color.toString(16).padStart(6, "0")}`; fillAlpha = s.alpha; }
    }
    return { lineColorHex, lineAlpha, fillColorHex, fillAlpha };
}

function getCachedTexture(path)
{
    if (!path || path.trim() === "")
        return null;
    if (textureCache.has(path))
        return textureCache.get(path);

    loadTexture(path).then(tex =>
    {
        if (tex)
            textureCache.set(path, tex);
    }).catch(err =>
    {
        console.warn(`${MODULE}|Failed to load texture:${path}`, err);
    });
    return null;
}

function drawSolidFallback(template, config)
{
    const highlightLayer = _fillLayerFor(template);
    if (!highlightLayer)
        return;

    const { lineColorHex, lineAlpha, fillColorHex, fillAlpha } = sampleEffectiveColors(config);
    const fillColor = Color.from(fillColorHex);
    const lineColor = Color.from(lineColorHex);
    const drawLine = config.lineType !== LINE_TYPES.NONE;
    const drawFill = config.fillType !== FILL_TYPES.NONE;
    const effectiveFillAlpha = config.fillPulse ? getPulsedFillOpacity(template.id, fillAlpha) : fillAlpha;

    if (canvas.grid.type === CONST.GRID_TYPES.GRIDLESS)
    {
        const shape = template._getGridHighlightShape?.() ?? template.shape;
        if (!shape)
            return;
        if (drawFill)
        {
            highlightLayer.beginFill(fillColor, effectiveFillAlpha);
            highlightLayer.lineStyle(0);
            highlightLayer.drawShape(shape);
            highlightLayer.endFill();
        }
        if (drawLine)
            _drawShapeBorder(template, config, lineColor, lineAlpha);
        else
            _destroyBorderGfx(template);
        return;
    }

    const grid = canvas.grid;
    const positions = template._getGridHighlightPositions();
    const cellShapes = [];
    const keep = _cellFilterFor(template.document);
    const { skipKeys, unionCellShapes } = _groupOwnership(template);

    for (const { x, y } of positions)
    {
        const cx = x + (grid.sizeX / 2);
        const cy = y + (grid.sizeY / 2);
        if (keep && !keep(cx, cy))
            continue;
        const key = _cellKey(cx, cy);
        if (skipKeys?.has(key))
            continue;
        const points = grid.getShape();
        for (const point of points) { point.x += cx; point.y += cy; }
        const shape = new PIXI.Polygon(points);
        cellShapes.push({ shape, points });

        if (drawFill)
        {
            highlightLayer.beginFill(fillColor, effectiveFillAlpha);
            highlightLayer.drawShape(shape);
            highlightLayer.endFill();
        }
    }

    if (drawLine)
        _drawCellsBorder(template, cellShapes, config, lineColor, lineAlpha, template.id, unionCellShapes);
    else
        _destroyBorderGfx(template);
}

function _drawCellsBorder(template, cellShapes, config, lineColor, lineAlpha, templateId, unionCellShapes = null)
{
    const gfx = _getBorderGfx(template);
    if (!gfx)
        return;
    gfx.clear();
    const ox = template.document.x ?? 0;
    const oy = template.document.y ?? 0;
    const isDashed = config.lineType === LINE_TYPES.DASHED;
    if (config.radiusOffset)
    {
        _drawLoops(gfx, _offsetOutline(template, config.radiusOffset), config, lineColor, lineAlpha, templateId);
        return;
    }
    const edgeCount = new Map();
    const tally = (points) =>
    {
        for (let i = 0; i < points.length; i++)
        {
            const p1 = points[i], p2 = points[(i + 1) % points.length];
            const x1 = Math.round(p1.x * 10) / 10, y1 = Math.round(p1.y * 10) / 10;
            const x2 = Math.round(p2.x * 10) / 10, y2 = Math.round(p2.y * 10) / 10;
            const key = `${Math.min(x1, x2)},${Math.min(y1, y2)}-${Math.max(x1, x2)},${Math.max(y1, y2)}`;
            edgeCount.set(key, (edgeCount.get(key) || 0) + 1);
        }
    };
    // when merged into a group, tally the deduped group union; otherwise tally this template's own cells
    if (unionCellShapes)
        for (const { points } of unionCellShapes)
            tally(points);
    else
        for (const { points } of cellShapes)
            tally(points);
    gfx.lineStyle(config.lineWidth, lineColor, lineAlpha);
    const dashOffset = getDashOffset(templateId);
    for (const { points } of cellShapes)
    {
        for (let i = 0; i < points.length; i++)
        {
            const p1 = points[i], p2 = points[(i + 1) % points.length];
            const x1 = Math.round(p1.x * 10) / 10, y1 = Math.round(p1.y * 10) / 10;
            const x2 = Math.round(p2.x * 10) / 10, y2 = Math.round(p2.y * 10) / 10;
            const key = `${Math.min(x1, x2)},${Math.min(y1, y2)}-${Math.max(x1, x2)},${Math.max(y1, y2)}`;
            if (edgeCount.get(key) !== 1)
                continue;
            const lp1 = { x: p1.x - ox, y: p1.y - oy };
            const lp2 = { x: p2.x - ox, y: p2.y - oy };
            if (isDashed)
            {
                drawDashedPolygon(gfx, [lp1, lp2], { dashSize: config.lineDashSize, gapSize: config.lineGapSize, offset: dashOffset, closed: false });
            }
            else
            {
                gfx.moveTo(lp1.x, lp1.y);
                gfx.lineTo(lp2.x, lp2.y);
            }
        }
    }
}

function _drawDashedShapeOutline(template, shape, config, lineColor, lineAlpha, templateId)
{
    const gfx = _getBorderGfx(template);
    if (!gfx)
        return;
    gfx.clear();
    gfx.lineStyle(config.lineWidth, lineColor, lineAlpha);
    const dashOffset = getDashOffset(templateId);
    let points = [];
    if (shape instanceof PIXI.Polygon)
    {
        for (let i = 0; i < shape.points.length; i += 2)
            points.push({ x: shape.points[i], y: shape.points[i + 1] });
    }
    else if (shape instanceof PIXI.Circle)
    {
        const segs = 64;
        for (let i = 0; i < segs; i++)
        {
            const t = (i / segs) * Math.PI * 2;
            points.push({ x: shape.x + Math.cos(t) * shape.radius, y: shape.y + Math.sin(t) * shape.radius });
        }
    }
    else if (shape instanceof PIXI.Rectangle)
    {
        points = [
            { x: shape.x, y: shape.y },
            { x: shape.x + shape.width, y: shape.y },
            { x: shape.x + shape.width, y: shape.y + shape.height },
            { x: shape.x, y: shape.y + shape.height }
        ];
    }
    if (points.length)
    {
        drawDashedPolygon(gfx, points, { dashSize: config.lineDashSize, gapSize: config.lineGapSize, offset: dashOffset, closed: true });
    }
}

const CLIPPER_SCALE = 100;

function _offsetLoops(polygons, offset)
{
    if (!globalThis.ClipperLib || !polygons.length)
        return polygons;
    const toPath = (points) => points.map(point => ({ X: Math.round(point.x * CLIPPER_SCALE), Y: Math.round(point.y * CLIPPER_SCALE) }));
    const clipper = new ClipperLib.Clipper();
    clipper.AddPaths(polygons.map(toPath), ClipperLib.PolyType.ptSubject, true);
    const union = new ClipperLib.Paths();
    clipper.Execute(ClipperLib.ClipType.ctUnion, union, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    const offsetter = new ClipperLib.ClipperOffset(2, 0.25 * CLIPPER_SCALE);
    offsetter.AddPaths(union, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    const result = new ClipperLib.Paths();
    offsetter.Execute(result, offset * CLIPPER_SCALE);
    return result.map(path => path.map(point => ({ x: point.X / CLIPPER_SCALE, y: point.Y / CLIPPER_SCALE })));
}

const _offsetCache = new Map();

function _offsetOutline(template, offset)
{
    const grid = canvas.grid;
    const keep = _cellFilterFor(template.document);
    const cells = [];
    for (const { x, y } of template._getGridHighlightPositions?.() ?? [])
    {
        const cx = x + (grid.sizeX / 2);
        const cy = y + (grid.sizeY / 2);
        if (!keep || keep(cx, cy))
            cells.push({ cx, cy });
    }
    const ox = template.document.x ?? 0;
    const oy = template.document.y ?? 0;
    const key = `${offset}|${ox},${oy}|${cells.map(cell => _cellKey(cell.cx, cell.cy)).join(";")}`;
    const cached = _offsetCache.get(template.id);
    if (cached?.key === key)
        return cached.loops;
    const polygons = cells.map(({ cx, cy }) =>
    {
        const points = grid.getShape();
        for (const point of points) { point.x += cx; point.y += cy; }
        return points;
    });
    const loops = _offsetLoops(polygons, offset).map(loop => loop.map(point => ({ x: point.x - ox, y: point.y - oy })));
    _offsetCache.set(template.id, { key, loops });
    return loops;
}

function _offsetShape(shape, offset)
{
    if (!offset || !shape)
        return shape;
    if (shape instanceof PIXI.Circle)
        return new PIXI.Circle(shape.x, shape.y, Math.max(0, shape.radius + offset));
    if (shape instanceof PIXI.Rectangle)
        return new PIXI.Rectangle(shape.x - offset, shape.y - offset, Math.max(0, shape.width + (offset * 2)), Math.max(0, shape.height + (offset * 2)));
    return shape;
}

function _polygonPoints(shape)
{
    const points = [];
    for (let index = 0; index < shape.points.length; index += 2)
        points.push({ x: shape.points[index], y: shape.points[index + 1] });
    return points;
}

function _drawLoops(gfx, loops, config, lineColor, lineAlpha, templateId)
{
    gfx.lineStyle(config.lineWidth, lineColor, lineAlpha);
    const dashOffset = getDashOffset(templateId);
    for (const loop of loops)
    {
        if (loop.length < 2)
            continue;
        if (config.lineType === LINE_TYPES.DASHED)
            drawDashedPolygon(gfx, loop, { dashSize: config.lineDashSize, gapSize: config.lineGapSize, offset: dashOffset, closed: true });
        else
            gfx.drawPolygon(loop.flatMap(point => [point.x, point.y]));
    }
}

function _drawShapeBorder(template, config, lineColor, lineAlpha)
{
    const gfx = _getBorderGfx(template);
    if (!gfx)
        return;
    gfx.clear();
    // Border gfx is a child of the template (local coords), so use the unshifted shape, not the world one.
    if (config.radiusOffset && template.shape instanceof PIXI.Polygon)
    {
        _drawLoops(gfx, _offsetLoops([_polygonPoints(template.shape)], config.radiusOffset), config, lineColor, lineAlpha, template.id);
        return;
    }
    const borderShape = _offsetShape(template.shape, config.radiusOffset);
    if (!borderShape)
        return;
    if (config.lineType === LINE_TYPES.SOLID)
    {
        gfx.lineStyle(config.lineWidth, lineColor, lineAlpha);
        gfx.drawShape(borderShape);
    }
    else if (config.lineType === LINE_TYPES.DASHED)
    {
        _drawDashedShapeOutline(template, borderShape, config, lineColor, lineAlpha, template.id);
    }
}

const _geometryCache = new Map();

function _buildGeometry(template)
{
    const grid = canvas.grid;
    const positions = template._getGridHighlightPositions();
    const edgeCount = new Map();
    const hexShapes = [];

    for (const { x, y } of positions)
    {
        const cx = x + (grid.sizeX / 2);
        const cy = y + (grid.sizeY / 2);
        const points = grid.getShape();
        for (const point of points) { point.x += cx; point.y += cy; }

        const shape = new PIXI.Polygon(points);
        hexShapes.push({ shape, points });

        for (let i = 0; i < points.length; i++)
        {
            const p1 = points[i];
            const p2 = points[(i + 1) % points.length];
            const x1 = Math.round(p1.x * 10) / 10;
            const y1 = Math.round(p1.y * 10) / 10;
            const x2 = Math.round(p2.x * 10) / 10;
            const y2 = Math.round(p2.y * 10) / 10;
            const edgeKey = `${Math.min(x1, x2)},${Math.min(y1, y2)}-${Math.max(x1, x2)},${Math.max(y1, y2)}`;
            edgeCount.set(edgeKey, (edgeCount.get(edgeKey) || 0) + 1);
        }
    }
    return { hexShapes, edgeCount };
}

function _getCachedGeometry(template)
{
    const doc = template.document;
    const key = `${doc.x},${doc.y},${doc.distance},${doc.direction},${doc.angle},${doc.t}`;
    const cached = _geometryCache.get(template.id);
    if (cached && cached.key === key)
        return cached;
    const geom = _buildGeometry(template);
    geom.key = key;
    _geometryCache.set(template.id, geom);
    return geom;
}

function highlightGridWithPattern(template)
{
    const doc = template.document;
    const highlightLayer = _fillLayerFor(template);
    if (!highlightLayer)
        return;

    highlightLayer.clear();
    highlightLayer.alpha = 1;
    // keep our fill above the grid wireframe; the above-tokens overlay must stay at index 0 of the template layer
    const parent = highlightLayer.parent;
    if (highlightLayer !== template._tmacAbove && parent && parent.children[parent.children.length - 1] !== highlightLayer)
    {
        parent.removeChild(highlightLayer);
        parent.addChild(highlightLayer);
    }
    const config = getPatternFillConfig(doc);
    const needsAnim = config.fillAnimation || config.fillPulse
    || !!config.lineColorAnimation || !!config.fillColorAnimation
    || (!!config.fillTextureOffsetAnimation && !config.fillTextureCentered) || config.lineDashOffsetAnimation !== 0;
    if (needsAnim)
        startAnimation(template); else
        stopAnimation(template);

    const { lineColorHex, lineAlpha, fillColorHex, fillAlpha } = sampleEffectiveColors(config);
    const lineColor = Color.from(lineColorHex);
    const drawLine = config.lineType !== LINE_TYPES.NONE;

    if (config.fillType !== FILL_TYPES.PATTERN)
    {
        _destroyCenterTexture(template);
        drawSolidFallback(template, config);
        return;
    }

    const texture = getCachedTexture(config.fillTexture);
    if (!texture)
    {
        _destroyCenterTexture(template);
        drawSolidFallback(template, config);
        loadTexture(config.fillTexture).then(tex =>
        {
            if (tex)
            {
                textureCache.set(config.fillTexture, tex);
                template.refresh();
            }
        }).catch(err =>
        {
            console.warn(`${MODULE}|Failed to load texture:${config.fillTexture}`, err);
        });
        return;
    }

    const fillColor = config.fillTextureSourceColor ? 0xFFFFFF : Color.from(fillColorHex);
    const { x: scaleX, y: scaleY } = config.fillTextureScale;
    const animOffset = getAnimationOffset(template.id);
    const finalOffsetX = (config.fillTextureOffset?.x ?? 0) + animOffset.x;
    const finalOffsetY = (config.fillTextureOffset?.y ?? 0) + animOffset.y;
    const fillOpacity = config.fillPulse ? getPulsedFillOpacity(template.id, fillAlpha) : fillAlpha;
    const fillMatrix = new PIXI.Matrix()
        .scale(scaleX / 100, scaleY / 100)
        .rotate(Math.toRadians(config.fillTextureRotation))
        .translate(finalOffsetX, finalOffsetY);

    if (canvas.grid.type === CONST.GRID_TYPES.GRIDLESS)
    {
        const shape = template._getGridHighlightShape?.() ?? template.shape;
        if (!shape)
            return;
        if (config.fillTextureCentered)
            _drawCenteredTexture(template, texture, config, [shape], fillColor, fillOpacity);
        else
        {
            _destroyCenterTexture(template);
            highlightLayer.beginTextureFill({ texture, color: fillColor, alpha: fillOpacity, matrix: fillMatrix });
            highlightLayer.lineStyle(0);
            highlightLayer.drawShape(shape);
            highlightLayer.endFill();
        }
        if (drawLine)
            _drawShapeBorder(template, config, lineColor, lineAlpha);
        else
            _destroyBorderGfx(template);
        return;
    }

    const { hexShapes } = _getCachedGeometry(template);
    const keep = _cellFilterFor(template.document);
    const { skipKeys, unionCellShapes } = _groupOwnership(template);
    const cellShapes = hexShapes
        .filter(({ points }) =>
        {
            let sx = 0, sy = 0;
            for (const p of points) { sx += p.x; sy += p.y; }
            const cx = sx / points.length, cy = sy / points.length;
            if (keep && !keep(cx, cy))
                return false;
            if (skipKeys?.has(_cellKey(cx, cy)))
                return false;
            return true;
        })
        .map(({ shape, points }) => ({ shape, points }));

    if (config.fillTextureCentered)
        _drawCenteredTexture(template, texture, config, cellShapes.map(({ shape }) => shape), fillColor, fillOpacity);
    else
    {
        _destroyCenterTexture(template);
        for (const { shape } of cellShapes)
        {
            highlightLayer.beginTextureFill({ texture, color: fillColor, alpha: fillOpacity, matrix: fillMatrix });
            highlightLayer.drawShape(shape);
            highlightLayer.endFill();
        }
    }

    if (drawLine)
        _drawCellsBorder(template, cellShapes, config, lineColor, lineAlpha, template.id, unionCellShapes);
    else
        _destroyBorderGfx(template);
}

function wrapHighlightGrid(wrapped, ...args)
{
    if (shouldUseCustomRender(this.document))
    {
        highlightGridWithPattern(this);
        return;
    }
    _destroyBorderGfx(this);
    _destroyAboveGfx(this);
    _destroyCenterTexture(this);
    return wrapped.call(this, ...args);
}

const DEFAULT_CUSTOM_CONTROL_ICON = "modules/templatemacro/assets/holosphere.svg";

function _suppressNativeShape(template)
{
    if (!template?.template || !template.document)
        return;
    const doc = template.document;
    const useCustom = shouldUseCustomRender(doc);
    if (useCustom && !tmfxHasEffect(doc))
    {
        template.template.alpha = 0;
        return;
    }
    template.template.alpha = tmfxTemplateAlpha(doc) * (doc.hidden ? 0.5 : 1);
    if (useCustom)
        _hideNativeOutline(template);
}

function _hideNativeOutline(template)
{
    const geometry = template.template?.geometry;
    if (!geometry?.graphicsData?.length)
        return;
    const keepShapeLine = !template.texture;
    for (const data of geometry.graphicsData)
    {
        const isShape = data.shape === template.shape;
        data.lineStyle.visible = keepShapeLine && isShape;
        if (!isShape)
            data.fillStyle.visible = false;
    }
    geometry.invalidate();
}

function _getBorderGfx(template)
{
    if (!template)
        return null;
    if (template._tmacBorder && !template._tmacBorder.destroyed)
        return template._tmacBorder;
    const gfx = new PIXI.Graphics();
    template._tmacBorder = gfx;
    template.addChild(gfx);
    return gfx;
}

function _destroyBorderGfx(template)
{
    const gfx = template?._tmacBorder;
    if (!gfx)
        return;
    gfx.parent?.removeChild(gfx);
    if (!gfx.destroyed)
        gfx.destroy();
    template._tmacBorder = null;
}

function _destroyAboveGfx(template)
{
    const gfx = template?._tmacAbove;
    if (!gfx)
        return;
    gfx.parent?.removeChild(gfx);
    if (!gfx.destroyed)
        gfx.destroy({ children: true });
    template._tmacAbove = null;
}

// Fill target: the grid highlight (under tokens) or our own world-coord layer on the
// template layer, which draws above them.
function _fillLayerFor(template)
{
    if (!template.document.getFlag(MODULE, "aboveTokens"))
    {
        _destroyAboveGfx(template);
        return canvas.interface.grid.getHighlightLayer(template.highlightId);
    }
    const highlight = canvas.interface.grid.getHighlightLayer(template.highlightId);
    if (highlight)
        highlight.clear();
    if (template._tmacAbove && !template._tmacAbove.destroyed)
        return template._tmacAbove;
    const gfx = new PIXI.Graphics();
    gfx.eventMode = "none";
    gfx.interactiveChildren = false;
    gfx.zIndex = -1;
    template._tmacAbove = gfx;
    // Behind the layer's objects container so control icons and ruler text stay visible and grabbable.
    canvas.templates?.addChildAt(gfx, 0);
    template.once("destroyed", () => _destroyAboveGfx(template));
    return gfx;
}

function _destroyCenterTexture(template)
{
    const sprite = template?._tmacCenterTex;
    const mask = template?._tmacCenterMask;
    if (sprite)
    {
        sprite.mask = null;
        sprite.parent?.removeChild(sprite);
        if (!sprite.destroyed)
            sprite.destroy();
        template._tmacCenterTex = null;
    }
    if (mask)
    {
        mask.parent?.removeChild(mask);
        if (!mask.destroyed)
            mask.destroy();
        template._tmacCenterMask = null;
    }
}

// One un-tiled copy of the texture on the highlight layer (world coords), clipped to the drawn cells.
function _drawCenteredTexture(template, texture, config, shapes, tint, alpha)
{
    const layer = _fillLayerFor(template);
    if (!layer || !shapes.length)
    {
        _destroyCenterTexture(template);
        return;
    }

    if (!template._tmacCenterTex || template._tmacCenterTex.destroyed)
    {
        _destroyCenterTexture(template);
        const sprite = new PIXI.Sprite(texture);
        sprite.anchor.set(0.5, 0.5);
        const mask = new PIXI.Graphics();
        sprite.mask = mask;
        template._tmacCenterTex = sprite;
        template._tmacCenterMask = mask;
        template.once("destroyed", () => _destroyCenterTexture(template));
    }

    const sprite = template._tmacCenterTex;
    const mask = template._tmacCenterMask;
    if (sprite.texture !== texture)
        sprite.texture = texture;

    // Foundry only drives video playback for its own objects; a raw sprite gets a paused element.
    const videoSource = texture.baseTexture?.resource?.source;
    if (videoSource instanceof HTMLVideoElement && videoSource.paused)
    {
        if (texture.baseTexture.resource.autoUpdate === false)
            texture.baseTexture.resource.autoUpdate = true;
        game.video?.play?.(videoSource, { loop: true, volume: 0 }) ?? videoSource.play?.();
    }
    if (sprite.parent !== layer)
        layer.addChild(sprite);
    if (mask.parent !== layer)
        layer.addChild(mask);

    mask.clear();
    mask.beginFill(0xFFFFFF, 1);
    for (const shape of shapes)
        mask.drawShape(shape);
    mask.endFill();

    const bounds = mask.getLocalBounds();
    const sizeFactor = config.fillTextureScaleWithSize ? Math.max(1, Number(template.document.distance) || 1) : 1;
    sprite.width = texture.width * (config.fillTextureScale.x / 100) * sizeFactor;
    sprite.height = texture.height * (config.fillTextureScale.y / 100) * sizeFactor;
    sprite.rotation = Math.toRadians(config.fillTextureRotation);
    sprite.position.set(
        bounds.x + (bounds.width / 2) + (config.fillTextureOffset?.x ?? 0),
        bounds.y + (bounds.height / 2) + (config.fillTextureOffset?.y ?? 0)
    );
    sprite.tint = tint;
    sprite.alpha = alpha;
    sprite.visible = true;
}

async function _applyCustomControlIcon(template, { restore = false } = {})
{
    if (!template?.controlIcon)
        return;
    const useCustom = shouldUseCustomRender(template.document);
    if (!useCustom && !restore)
        return;
    const entryIcon = template.document.getFlag(MODULE, "libraryEntryIcon") || "";
    // FA classes can't drive a PIXI sprite, fall back when the entry icon is one
    const customPath = (entryIcon && !entryIcon.startsWith("fa-")) ? entryIcon : DEFAULT_CUSTOM_CONTROL_ICON;
    const path = useCustom ? customPath : CONFIG.controlIcons.template;
    const tex = textureCache.get(path) ?? await loadTexture(path);
    if (tex)
        textureCache.set(path, tex);
    const iconSprite = template.controlIcon?.icon ?? template.controlIcon?.children?.find?.(c => c instanceof PIXI.Sprite);
    if (tex && iconSprite && !iconSprite.destroyed)
    {
        iconSprite.texture = tex;
    }
}

const _tmfxResyncTimers = new Map();

function _resyncTmfxFilters(template)
{
    const id = template?.document?.id;
    const tm = window.TokenMagic;
    if (!id || !tm?._singleLoadFilters || !template.document?.flags?.tokenmagic?.filters?.length)
        return;
    const map = tm._getAnimeMap?.();
    if (map)
    {
        for (const [key, anime] of map)
            if (anime?.puppet?.placeableId === id)
                map.delete(key);
    }
    tm._clearImgFiltersByPlaceable(template);
    tm._singleLoadFilters(template);
    _suppressNativeShape(template);
}

function _tmfxNeedsResync(template)
{
    const tm = window.TokenMagic;
    const flagFilters = template.document?.flags?.tokenmagic?.filters;
    if (!(tm?._getAnimeMap && flagFilters?.length))
        return false;
    const applied = template.template?.filters?.filter(entry => entry.filterId) ?? [];
    if (!applied.length)
        return true;
    const puppets = new Set();
    for (const anime of tm._getAnimeMap().values())
        puppets.add(anime.puppet);
    return applied.some(entry => entry.animated && !puppets.has(entry));
}

function _scheduleTmfxResync(template, attempt = 0)
{
    const id = template?.document?.id;
    if (!id || template._original || template.isPreview)
        return;
    clearTimeout(_tmfxResyncTimers.get(id));
    _tmfxResyncTimers.set(id, setTimeout(() =>
    {
        _tmfxResyncTimers.delete(id);
        if (!template.loadingRequest && _tmfxNeedsResync(template))
            _resyncTmfxFilters(template);
        if (attempt < 12)
            _scheduleTmfxResync(template, attempt + 1);
    }, 150));
}

function zoneCellPositions(template)
{
    const cells = template.document?.getFlag(MODULE, "cells");
    if (!Array.isArray(cells) || !cells.length)
        return null;

    const grid = canvas.grid;
    const anchor = template.document.getFlag(MODULE, "cellsAnchor");
    const now = grid.getOffset({ x: template.document.x, y: template.document.y });
    const moved = Array.isArray(anchor) && (anchor[0] !== now.i || anchor[1] !== now.j);

    const shift = ([i, j]) =>
    {
        if (!moved)
            return { i, j };
        if (!grid.isHexagonal)
            return { i: i + now.i - anchor[0], j: j + now.j - anchor[1] };

        const from = grid.getCube({ i: anchor[0], j: anchor[1] });
        const to = grid.getCube(now);
        const cell = grid.getCube({ i, j });
        return grid.getOffset({ q: cell.q + to.q - from.q, r: cell.r + to.r - from.r, s: cell.s + to.s - from.s });
    };

    return cells.map(cell => grid.getTopLeftPoint(shift(cell)));
}

function wrapGridHighlightPositions(wrapped, ...args)
{
    return zoneCellPositions(this) ?? wrapped.call(this, ...args);
}

export function registerPatternFillHooks()
{
    preloadTextures();

    if (game.modules.get("lib-wrapper")?.active)
    {
        libWrapper.register(MODULE, "MeasuredTemplate.prototype.highlightGrid", wrapHighlightGrid, "MIXED");
        libWrapper.register(MODULE, "MeasuredTemplate.prototype._getGridHighlightPositions", wrapGridHighlightPositions, "MIXED");
    }
    else
    {
        const originalHighlightGrid = MeasuredTemplate.prototype.highlightGrid;
        MeasuredTemplate.prototype.highlightGrid = function(...args)
        {
            return wrapHighlightGrid.call(this, originalHighlightGrid, ...args);
        };

        const originalHighlightPositions = MeasuredTemplate.prototype._getGridHighlightPositions;
        MeasuredTemplate.prototype._getGridHighlightPositions = function(...args)
        {
            return wrapGridHighlightPositions.call(this, originalHighlightPositions, ...args);
        };
    }

    Hooks.on("updateMeasuredTemplate", (doc, changes) =>
    {
        if (changes.flags?.templatemacro || changes.flags?.tokenmagic || "x" in changes || "y" in changes || "distance" in changes
        || "direction" in changes || "angle" in changes || "width" in changes || "elevation" in changes)
        {
            const template = doc.object;
            if (!template)
                return;
            const useCustomChanged = "useCustomRender" in (changes.flags?.templatemacro ?? {});
            setTimeout(() =>
            {
                if (template.destroyed)
                    return;
                template.refresh();
                if (useCustomChanged)
                    _applyCustomControlIcon(template, { restore: true });
                _refreshMergeSiblings(doc);
            }, 50);
            if (isTmfxActive())
                _scheduleTmfxResync(template);
        }
    });

    Hooks.on("createMeasuredTemplate", (doc) => setTimeout(() => _refreshMergeSiblings(doc), 80));

    Hooks.on("deleteMeasuredTemplate", (doc) =>
    {
        clearTimeout(_tmfxResyncTimers.get(doc.id));
        _tmfxResyncTimers.delete(doc.id);
        _geometryCache.delete(doc.id);
        _offsetCache.delete(doc.id);
        const state = animationState.get(doc.id);
        if (state)
        {
            canvas.app.ticker.remove(state.tickBound);
            animationState.delete(doc.id);
        }
        const text = centerLabelObjects.get(doc.id);
        if (text)
        {
            text.parent?.removeChild(text);
            if (!text.destroyed)
                text.destroy();
            centerLabelObjects.delete(doc.id);
        }
        if (doc.object)
        {
            _destroyBorderGfx(doc.object);
            _destroyCenterTexture(doc.object);
        }
        setTimeout(() => _refreshMergeSiblings(doc), 50);
    });

    Hooks.on("drawMeasuredTemplate", (template) =>
    {
        _refreshCenterLabel(template);
        _applyCustomControlIcon(template);
        _suppressNativeShape(template);
        if (game.modules.get("tokenmagic")?.active)
            _scheduleTmfxResync(template);
    });

    Hooks.on("refreshMeasuredTemplate", (template) =>
    {
        _suppressNativeShape(template);
        _refreshCenterLabel(template);
    });

    Hooks.on("canvasReady", async () =>
    {
        _tmLabelLayer = null;
        centerLabelObjects.clear();
        _geometryCache.clear();
        _offsetCache.clear();
        const templates = canvas.templates?.placeables ?? [];
        for (const template of templates)
            _suppressNativeShape(template);
        const texturesToLoad = new Set([DEFAULT_PATTERN_TEXTURE]);

        for (const template of templates)
        {
            if (shouldUsePatternFill(template.document))
            {
                const config = getPatternFillConfig(template.document);
                if (config.fillTexture)
                    texturesToLoad.add(config.fillTexture);
            }
        }

        const loadPromises = [];
        for (const texturePath of texturesToLoad)
        {
            if (texturePath && !textureCache.has(texturePath))
            {
                loadPromises.push(
                    loadTexture(texturePath)
                        .then(tex =>
                        {
                            if (tex)
                                textureCache.set(texturePath, tex);
                        })
                        .catch(err => { console.warn(`${MODULE}|Failed to preload:${texturePath}`, err); })
                );
            }
        }

        if (loadPromises.length > 0)
            await Promise.all(loadPromises);

        for (const template of templates)
        {
            if (shouldUsePatternFill(template.document))
                template.refresh();
        }
    });
}
