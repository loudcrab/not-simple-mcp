// Not Simple MCP — Natural Cursor Motion Physics (Fitts's Law + Minimum-Jerk + Arc + Overshoot)
interface MotionOptions {
  durationOverride?: number;
  isDrag?: boolean;
  arcSign?: number;
  arcScale?: number;
  enableOvershoot?: boolean;
  overshootScale?: number;
}

interface Point {
  x: number;
  y: number;
}

export interface Trajectory {
  duration: number;
  distance: number;
  sample(t: number): Point & { angle: number };
}

interface CursorMotion {
  clamp(v: number, min: number, max: number): number;
  quinticEase(u: number): number;
  computeDuration(dist: number, opts?: MotionOptions): number;
  buildTrajectory(start: Point, end: Point, opts?: MotionOptions): Trajectory;
}

declare global {
  var NsmCursorMotion: CursorMotion;
}

(function () {
  function clamp(v: number, min: number, max: number) {
    return Math.min(max, Math.max(min, v));
  }

  function quinticEase(u: number) {
    return u * u * u * (10 + u * (-15 + 6 * u));
  }

  function computeDuration(dist: number, opts?: MotionOptions) {
    if (opts && typeof opts.durationOverride === 'number' && opts.durationOverride > 0) {
      return opts.durationOverride;
    }
    if (dist < 1) return 0;
    const base = 130 + 105 * Math.log2(dist / 18 + 1);
    const mult = opts && opts.isDrag ? 1.25 : 1;
    return Math.round(clamp(base * mult, 140, 620));
  }

  function buildTrajectory(start: Point, end: Point, opts?: MotionOptions): Trajectory {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.hypot(dx, dy);
    const duration = computeDuration(dist, opts);

    if (dist < 1 || duration === 0) {
      return {
        duration: 0,
        distance: dist,
        sample() {
          return { x: end.x, y: end.y, angle: 0 };
        },
      };
    }

    const ux = dx / dist;
    const uy = dy / dist;
    const px = -uy;
    const py = ux;

    const arcSign = opts && opts.arcSign !== undefined ? opts.arcSign : Math.random() < 0.5 ? 1 : -1;
    const arcScale = opts && opts.arcScale !== undefined ? opts.arcScale : 0.7 + Math.random() * 0.6;
    const arcMag = Math.min(28, dist * 0.055) * arcScale * arcSign;

    const shouldOvershoot =
      opts && opts.enableOvershoot !== undefined
        ? opts.enableOvershoot
        : !(opts && opts.isDrag) && dist > 260;
    const overshootScale =
      opts && opts.overshootScale !== undefined ? opts.overshootScale : 0.8 + Math.random() * 0.4;
    const overshootMag = shouldOvershoot ? Math.min(6, dist * 0.012) * overshootScale : 0;

    return {
      duration,
      distance: dist,
      sample(t: number) {
        const u = clamp(t, 0, 1);
        let s;
        let arcOffset;

        if (overshootMag > 0) {
          if (u < 0.88) {
            const p = u / 0.88;
            s = quinticEase(p) * (1 + overshootMag / dist);
            arcOffset = arcMag * Math.sin(Math.PI * p);
          } else {
            const p = (u - 0.88) / 0.12;
            const os = overshootMag / dist;
            s = 1 + os * (1 - quinticEase(p));
            arcOffset = 0;
          }
        } else {
          s = quinticEase(u);
          arcOffset = arcMag * Math.sin(Math.PI * u);
        }

        const x = start.x + dx * s + px * arcOffset;
        const y = start.y + dy * s + py * arcOffset;
        const velProfile = 30 * u * u * (1 - u) * (1 - u);
        const angle = clamp((dx / Math.max(dist, 80)) * velProfile * 3.5, -7, 7);
        return { x, y, angle };
      },
    };
  }

  globalThis.NsmCursorMotion = {
    clamp,
    quinticEase,
    computeDuration,
    buildTrajectory,
  };
})();
