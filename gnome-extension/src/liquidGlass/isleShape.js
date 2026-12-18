// Isle's island outline, in the island actor's own pixels. The numbers are the
// ones its cairo path uses: a cap down to the bar, concave shoulders, then a
// body with rounded bottom corners. A pill (pillGap a number) has none of that: its body floats gap below the top,
// round at all four corners, with no bar and no shoulders. scale is the stage's CSS scale, because
// the shoulder fade is in CSS pixels.
export const ISLAND_SHOULDER_FADE = 4;

// Null when the actor is not Isle's island: the springs are not part of its public API.
export function metricsFromIsland(island) {
    const source = island;
    const width = source._width?.value;
    const height = source._height?.value;
    const radius = source._radius?.value;
    const shoulder = source._shoulder?.value;
    if (![width, height, radius, shoulder].every(n => typeof n === 'number' && Number.isFinite(n)))
        return null;
    return {
        width: Math.max(0, width),
        height: Math.max(0, height),
        radius: Math.max(0, radius),
        shoulder: Math.max(0, shoulder),
        topInset: Math.max(0, Number.isFinite(source._topInset) ? source._topInset : 0),
        fraction: Number.isFinite(source._islandFraction) ? source._islandFraction : 0,
        pillGap: typeof source._pillGap === 'number' && Number.isFinite(source._pillGap) ? Math.max(0, source._pillGap) : null,
    };
}

// Null when there is nothing to draw yet (the island opens from nothing).
export function islandOutline(metrics, scale) {
    const { width, height, shoulder: margin } = metrics;
    if (!(width >= 1) || !(height >= 1))
        return null;
    const bar = Math.min(metrics.topInset, height);
    const shoulder = Math.min(margin, Math.max(0, (height - bar) / 2));
    if (typeof metrics.pillGap === 'number') {
        // The island's own `_box` and `_bodyRadius`: all four corners share one radius, at most half the body.
        const gap = Math.min(metrics.pillGap, height);
        const crown = Math.max(0, Math.min(metrics.radius, (height - gap) / 2, width / 2));
        return {
            cx: metrics.fraction + margin + width / 2,
            bar: 0,
            body: width / 2,
            shoulder: 0,
            radius: crown,
            crown,
            gap,
            height,
        };
    }
    const fade = ISLAND_SHOULDER_FADE * Math.max(scale, 1);
    const hanging = Math.min(1, margin / fade);
    const radius = Math.max(0, Math.min(metrics.radius, height - bar * hanging - shoulder, width / 2));
    return {
        cx: metrics.fraction + margin + width / 2,
        bar,
        body: width / 2,
        shoulder,
        radius,
        crown: 0,
        gap: 0,
        height,
    };
}
