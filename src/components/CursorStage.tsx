import React, { useEffect, useRef } from 'react';

interface TrailPoint {
  x: number;
  y: number;
  time: number;
}

const TRAIL_LIFETIME_MS = 320;
const MAX_TRAIL_POINTS = 24;
const GLOW_LERP = 0.16;

interface CursorStageProps {
  enabled: boolean;
}

export const CursorStage: React.FC<CursorStageProps> = ({ enabled }) => {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const layer = layerRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') ?? null;
    if (!layer || !canvas || !ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();

    let targetX = width * 0.5;
    let targetY = height * 0.35;
    let currentX = targetX;
    let currentY = targetY;
    let targetOpacity = 0;
    let currentOpacity = 0;
    let hasMoved = false;

    const trail: TrailPoint[] = [];
    let rafId = 0;

    const drawTrail = (now: number) => {
      ctx.clearRect(0, 0, width, height);

      while (trail.length > 0 && now - trail[0].time > TRAIL_LIFETIME_MS) {
        trail.shift();
      }

      if (trail.length < 2 || currentOpacity < 0.02) {
        return;
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalCompositeOperation = 'lighter';

      for (let i = 1; i < trail.length; i++) {
        const p0 = trail[i - 1];
        const p1 = trail[i];
        const age = now - p1.time;
        const life = Math.max(0, 1 - age / TRAIL_LIFETIME_MS);
        const progress = i / (trail.length - 1);
        const alpha = life * life * progress * 0.24 * currentOpacity;
        if (alpha <= 0.003) continue;

        const prevMidX = i === 1 ? p0.x : (trail[i - 2].x + p0.x) * 0.5;
        const prevMidY = i === 1 ? p0.y : (trail[i - 2].y + p0.y) * 0.5;
        const nextMidX = (p0.x + p1.x) * 0.5;
        const nextMidY = (p0.y + p1.y) * 0.5;

        // Soft outer copper bloom
        ctx.beginPath();
        ctx.moveTo(prevMidX, prevMidY);
        ctx.quadraticCurveTo(p0.x, p0.y, nextMidX, nextMidY);
        ctx.strokeStyle = `rgba(184, 115, 51, ${(alpha * 0.55).toFixed(4)})`;
        ctx.lineWidth = 1.5 + progress * 6.5 * life;
        ctx.stroke();

        // Crisp warm amber core ribbon
        ctx.beginPath();
        ctx.moveTo(prevMidX, prevMidY);
        ctx.quadraticCurveTo(p0.x, p0.y, nextMidX, nextMidY);
        ctx.strokeStyle = `rgba(212, 154, 106, ${alpha.toFixed(4)})`;
        ctx.lineWidth = 0.7 + progress * 1.9 * life;
        ctx.stroke();
      }

      ctx.restore();
    };

    const tick = (now: number) => {
      rafId = 0;

      const dx = targetX - currentX;
      const dy = targetY - currentY;
      currentX += dx * GLOW_LERP;
      currentY += dy * GLOW_LERP;
      currentOpacity += (targetOpacity - currentOpacity) * 0.14;

      if (Math.abs(dx) < 0.25) currentX = targetX;
      if (Math.abs(dy) < 0.25) currentY = targetY;
      if (Math.abs(targetOpacity - currentOpacity) < 0.005) {
        currentOpacity = targetOpacity;
      }

      layer.style.setProperty('--cursor-x', `${currentX.toFixed(1)}px`);
      layer.style.setProperty('--cursor-y', `${currentY.toFixed(1)}px`);
      layer.style.setProperty('--cursor-opacity', currentOpacity.toFixed(3));

      drawTrail(now);

      const glowMoving =
        Math.abs(targetX - currentX) > 0.25 ||
        Math.abs(targetY - currentY) > 0.25 ||
        Math.abs(targetOpacity - currentOpacity) > 0.005;

      if (glowMoving || trail.length > 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleTick = () => {
      if (!rafId && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const x = e.clientX;
      const y = e.clientY;
      const now = performance.now();

      if (!hasMoved) {
        hasMoved = true;
        currentX = x;
        currentY = y;
      }

      targetX = x;
      targetY = y;
      targetOpacity = 1;

      const last = trail[trail.length - 1];
      if (!last || Math.hypot(x - last.x, y - last.y) >= 3) {
        trail.push({ x, y, time: now });
        if (trail.length > MAX_TRAIL_POINTS) {
          trail.shift();
        }
      }

      scheduleTick();
    };

    const onPointerLeaveWindow = () => {
      targetOpacity = 0;
      scheduleTick();
    };

    const onVisibilityChange = () => {
      if (document.hidden && rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!document.hidden && (trail.length > 0 || targetOpacity > 0)) {
        scheduleTick();
      }
    };

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('mouseleave', onPointerLeaveWindow, { passive: true });
    window.addEventListener('blur', onPointerLeaveWindow, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('mouseleave', onPointerLeaveWindow);
      window.removeEventListener('blur', onPointerLeaveWindow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[5] overflow-hidden"
    >
      {/* Subtle architectural blueprint grid illuminated smoothly around the cursor */}
      <div className="poly-cursor-grid-reveal" />

      {/* Soft dual-layer copper-amber radial cursor glow */}
      <div className="poly-cursor-glow" />

      {/* Lightweight fading quadratic-bezier cursor light trail */}
      <canvas ref={canvasRef} className="block w-full h-full" />
    </div>
  );
};
