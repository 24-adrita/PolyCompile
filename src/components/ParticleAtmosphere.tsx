import React, { useEffect, useRef } from 'react';

interface ParticleAtmosphereProps {
  reducedMotion: boolean;
}

interface DotParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  baseAlpha: number;
  rgb: string;
  phaseX: number;
  phaseY: number;
  freqX: number;
  freqY: number;
  amp: number;
  fadePhase: number;
  fadeSpeed: number;
  hasGlow: boolean;
}

const PALETTE = [
  { rgb: '212, 154, 106', weight: 0.44 }, // #D49A6A warm copper
  { rgb: '184, 115, 51', weight: 0.24 },  // #B87333 muted bronze
  { rgb: '207, 194, 174', weight: 0.20 }, // #CFC2AE soft sand
  { rgb: '158, 151, 139', weight: 0.12 }, // #9E978B warm slate-sand
];

function pickColor(): string {
  const r = Math.random();
  let acc = 0;
  for (const item of PALETTE) {
    acc += item.weight;
    if (r <= acc) return item.rgb;
  }
  return PALETTE[0].rgb;
}

function createParticle(width: number, height: number): DotParticle {
  const depthRoll = Math.random();
  const isAccent = depthRoll > 0.91;
  const isMid = !isAccent && depthRoll > 0.68;

  const radius = isAccent
    ? 1.7 + Math.random() * 0.65
    : isMid
      ? 1.2 + Math.random() * 0.55
      : 0.75 + Math.random() * 0.45;

  const baseAlpha = isAccent
    ? 0.34 + Math.random() * 0.18
    : isMid
      ? 0.22 + Math.random() * 0.16
      : 0.13 + Math.random() * 0.15;

  const speed = isAccent
    ? 8 + Math.random() * 5
    : isMid
      ? 6 + Math.random() * 5
      : 3.5 + Math.random() * 4.5;

  const angle = Math.random() * Math.PI * 2;

  return {
    x: Math.random() * width,
    y: Math.random() * height,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    radius,
    baseAlpha,
    rgb: isAccent ? '212, 154, 106' : pickColor(),
    phaseX: Math.random() * Math.PI * 2,
    phaseY: Math.random() * Math.PI * 2,
    freqX: 0.18 + Math.random() * 0.26,
    freqY: 0.15 + Math.random() * 0.24,
    amp: isAccent ? 6 + Math.random() * 5 : 4 + Math.random() * 4,
    fadePhase: Math.random() * Math.PI * 2,
    fadeSpeed: 0.35 + Math.random() * 0.55,
    hasGlow: isAccent,
  };
}

export const ParticleAtmosphere: React.FC<ParticleAtmosphereProps> = ({ reducedMotion }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let particles: DotParticle[] = [];
    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    const initParticles = () => {
      const targetCount = Math.max(36, Math.min(68, Math.round((width * height) / 24000)));
      particles = Array.from({ length: targetCount }, () => createParticle(width, height));
    };

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      initParticles();
    };

    const drawFrame = (timeSec: number) => {
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const fadeFactor = reducedMotion
          ? 0.72
          : 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(timeSec * p.fadeSpeed + p.fadePhase));
        const alpha = p.baseAlpha * fadeFactor;
        if (alpha <= 0.01) continue;

        const drawX = reducedMotion ? p.x : p.x + Math.sin(timeSec * p.freqX + p.phaseX) * p.amp;
        const drawY = reducedMotion ? p.y : p.y + Math.cos(timeSec * p.freqY + p.phaseY) * p.amp;

        if (p.hasGlow) {
          const glowRadius = p.radius * 4.2;
          const grad = ctx.createRadialGradient(drawX, drawY, 0, drawX, drawY, glowRadius);
          grad.addColorStop(0, `rgba(${p.rgb}, ${(alpha * 0.42).toFixed(3)})`);
          grad.addColorStop(0.55, `rgba(${p.rgb}, ${(alpha * 0.12).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${p.rgb}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(drawX, drawY, glowRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = `rgba(${p.rgb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(drawX, drawY, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const step = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      elapsed += dt;

      const margin = 24;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        if (p.x < -margin) p.x = width + margin;
        else if (p.x > width + margin) p.x = -margin;

        if (p.y < -margin) p.y = height + margin;
        else if (p.y > height + margin) p.y = -margin;
      }

      drawFrame(elapsed);
      rafId = window.requestAnimationFrame(step);
    };

    resize();

    if (reducedMotion) {
      drawFrame(0);
    } else {
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(step);
    }

    const onResize = () => {
      resize();
      if (reducedMotion) {
        drawFrame(0);
      }
    };

    const onVisibilityChange = () => {
      if (reducedMotion) return;
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!rafId) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(step);
      }
    };

    window.addEventListener('resize', onResize, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [reducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 w-full h-full z-0"
    />
  );
};
