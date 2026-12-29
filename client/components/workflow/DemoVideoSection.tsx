"use client";

import * as React from "react";
import {
  Maximize2,
  Pause,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import styles from "./DemoVideoSection.module.scss";

const DEMO_VIDEO_SRC = "/launch%20video/Proxipilot-INR-4K-90fps.mp4";
const MAX_CANVAS_WIDTH = 1280;
const MAX_CANVAS_HEIGHT = 720;
const MIN_FRAME_INTERVAL_MS = 22; // ~45fps cap keeps 4K 90fps source butter-smooth with zero scroll jank

interface AcousticBounds {
  topCutoff: number;
  vidTop: number;
  vidBottom: number;
  bottomCutoff: number;
}

type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    cb: (now: number, metadata: unknown) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Inverse-square inspired perceptual speaker attenuation curve:
 *  d = 0 (inside video section) -> 1.0 (100% volume)
 *  d = 0.5 (1 section away)     -> ~0.23
 *  d = 1.0 (2 sections away)    -> 0.0 (silent & paused)
 */
function computeSpatialGain(distanceRatio: number): number {
  const d = clamp01(distanceRatio);
  if (d >= 1) return 0;
  return Math.pow(1 - d, 2.15);
}

export function DemoVideoSection() {
  const sectionRef = React.useRef<HTMLElement>(null);
  const frameWrapRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const videoRef = React.useRef<VideoWithRVFC | null>(null);

  const boundsRef = React.useRef<AcousticBounds | null>(null);
  const targetVolumeRef = React.useRef(0);
  const currentVolumeRef = React.useRef(0);
  const inZoneRef = React.useRef(false);
  const userPausedRef = React.useRef(false);
  const userMutedRef = React.useRef(false);
  const audioUnlockedRef = React.useRef(false);
  const srcAttachedRef = React.useRef(false);
  const hasFirstFrameRef = React.useRef(false);
  const lastDrawMsRef = React.useRef(0);
  const lastUiPctRef = React.useRef(-1);

  const [isPlaying, setIsPlaying] = React.useState(false);
  const [isMuted, setIsMuted] = React.useState(false);
  const [needsAudioGesture, setNeedsAudioGesture] = React.useState(false);
  const [volumePct, setVolumePct] = React.useState(0);
  const [hasFirstFrame, setHasFirstFrame] = React.useState(false);

  // Measure the exact document Y boundaries of 2 sections above and 2 sections below
  const measureAcousticBounds = React.useCallback(() => {
    const el = sectionRef.current;
    if (!el || typeof window === "undefined") return;

    const scrollY = window.scrollY;
    const vh = window.innerHeight || 800;
    const rect = el.getBoundingClientRect();
    const vidTop = rect.top + scrollY;
    const vidBottom = rect.bottom + scrollY;

    // Walk up to 2 sibling sections above
    let prev: Element | null = el.previousElementSibling;
    let prevCount = 0;
    let topCutoff = vidTop - vh * 2;
    while (prev && prevCount < 2) {
      const pRect = prev.getBoundingClientRect();
      if (pRect.height > 40) {
        topCutoff = pRect.top + scrollY;
        prevCount += 1;
      }
      prev = prev.previousElementSibling;
    }

    // Walk up to 2 sibling sections below
    let next: Element | null = el.nextElementSibling;
    let nextCount = 0;
    let bottomCutoff = vidBottom + vh * 2;
    while (next && nextCount < 2) {
      const nRect = next.getBoundingClientRect();
      if (nRect.height > 40) {
        bottomCutoff = nRect.bottom + scrollY;
        nextCount += 1;
      }
      next = next.nextElementSibling;
    }

    // Guarantee sensible span even if sections are tiny
    if (vidTop - topCutoff < vh * 0.8) topCutoff = vidTop - vh * 1.8;
    if (bottomCutoff - vidBottom < vh * 0.8) bottomCutoff = vidBottom + vh * 1.8;

    boundsRef.current = { topCutoff, vidTop, vidBottom, bottomCutoff };
  }, []);

  const ensureVideoAttached = React.useCallback(() => {
    const video = videoRef.current;
    if (!video || srcAttachedRef.current) return;
    srcAttachedRef.current = true;
    video.src = DEMO_VIDEO_SRC;
    video.load();
  }, []);

  const attemptPlay = React.useCallback(async (forceUnmute = false) => {
    const video = videoRef.current;
    if (!video || userPausedRef.current) return;
    ensureVideoAttached();

    const wantSound = !userMutedRef.current && (forceUnmute || audioUnlockedRef.current || true);
    if (wantSound && !userMutedRef.current) {
      video.muted = false;
      video.volume = clamp01(Math.max(0.01, currentVolumeRef.current || targetVolumeRef.current));
      try {
        await video.play();
        audioUnlockedRef.current = true;
        setIsMuted(false);
        setNeedsAudioGesture(false);
        setIsPlaying(true);
        return;
      } catch {
        // Browser blocked unmuted autoplay prior to first user gesture — seamlessly play muted
        video.muted = true;
        setNeedsAudioGesture(true);
      }
    } else {
      video.muted = true;
    }

    try {
      await video.play();
      setIsPlaying(true);
    } catch {
      // Ignored if element isn't ready yet
    }
  }, [ensureVideoAttached]);

  // Unlock spatial audio automatically on first user gesture anywhere on page
  React.useEffect(() => {
    const unlockAudio = () => {
      audioUnlockedRef.current = true;
      setNeedsAudioGesture(false);
      const video = videoRef.current;
      if (video && inZoneRef.current && !userMutedRef.current && !userPausedRef.current) {
        video.muted = false;
        video.volume = clamp01(currentVolumeRef.current || targetVolumeRef.current);
        if (video.paused) {
          void video.play().then(() => setIsPlaying(true)).catch(() => undefined);
        }
        setIsMuted(false);
      }
    };

    window.addEventListener("pointerdown", unlockAudio, { passive: true, once: true });
    window.addEventListener("keydown", unlockAudio, { passive: true, once: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  // Isolated GPU-accelerated canvas renderer + smooth acoustic physics loop
  React.useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    // desynchronized + alpha:false decouples canvas presentation from main-thread scroll compositor
    const ctx = canvas.getContext("2d", {
      alpha: false,
      desynchronized: true,
    });
    if (!ctx) return;

    let disposed = false;
    let audioRafId = 0;
    let rvfcHandle = 0;
    let fallbackDrawRaf = 0;

    const syncCanvasBackingSize = () => {
      const wrap = frameWrapRef.current;
      if (!wrap) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const rect = wrap.getBoundingClientRect();
      const targetW = Math.min(MAX_CANVAS_WIDTH, Math.max(320, Math.round(rect.width * dpr)));
      const targetH = Math.min(MAX_CANVAS_HEIGHT, Math.max(180, Math.round((targetW * 9) / 16)));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };

    const drawFrame = (nowMs: number) => {
      if (disposed || !inZoneRef.current) return;
      if (video.readyState >= 2 && nowMs - lastDrawMsRef.current >= MIN_FRAME_INTERVAL_MS) {
        lastDrawMsRef.current = nowMs;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!hasFirstFrameRef.current) {
          hasFirstFrameRef.current = true;
          setHasFirstFrame(true);
        }
      }
    };

    const scheduleVideoFrame = () => {
      if (disposed) return;
      if (typeof video.requestVideoFrameCallback === "function") {
        rvfcHandle = video.requestVideoFrameCallback((now) => {
          drawFrame(now);
          if (!disposed && !video.paused) {
            scheduleVideoFrame();
          }
        });
      } else {
        fallbackDrawRaf = window.requestAnimationFrame((now) => {
          drawFrame(now);
          if (!disposed && !video.paused) {
            scheduleVideoFrame();
          }
        });
      }
    };

    const handlePlayEvent = () => {
      setIsPlaying(true);
      scheduleVideoFrame();
    };

    const handlePauseEvent = () => {
      setIsPlaying(false);
    };

    const handleLoadedData = () => {
      syncCanvasBackingSize();
      if (video.readyState >= 2) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!hasFirstFrameRef.current) {
          hasFirstFrameRef.current = true;
          setHasFirstFrame(true);
        }
      }
    };

    video.addEventListener("play", handlePlayEvent);
    video.addEventListener("pause", handlePauseEvent);
    video.addEventListener("loadeddata", handleLoadedData);

    // Smoothly interpolate acoustic volume toward targetVolumeRef without zipper pops
    const tickAudioPhysics = () => {
      if (disposed) return;
      const target = userMutedRef.current ? 0 : targetVolumeRef.current;
      const current = currentVolumeRef.current;
      const diff = target - current;

      if (Math.abs(diff) > 0.004) {
        const nextVol = clamp01(current + diff * 0.14);
        currentVolumeRef.current = nextVol;

        if (!video.muted && !userMutedRef.current) {
          video.volume = nextVol;
        }

        const nextPct = Math.round(nextVol * 100);
        if (nextPct !== lastUiPctRef.current) {
          lastUiPctRef.current = nextPct;
          setVolumePct(nextPct);
        }

        audioRafId = window.requestAnimationFrame(tickAudioPhysics);
      } else {
        currentVolumeRef.current = target;
        if (!video.muted && !userMutedRef.current) {
          video.volume = target;
        }
        const finalPct = Math.round(target * 100);
        if (finalPct !== lastUiPctRef.current) {
          lastUiPctRef.current = finalPct;
          setVolumePct(finalPct);
        }

        // Completely silence & pause decoder once outside 2-section acoustic range
        if (!inZoneRef.current && !video.paused) {
          video.pause();
        }
        audioRafId = 0;
      }
    };

    const kickAudioRamp = () => {
      if (!audioRafId && !disposed) {
        audioRafId = window.requestAnimationFrame(tickAudioPhysics);
      }
    };

    const evaluateScrollAcoustics = () => {
      if (!boundsRef.current) measureAcousticBounds();
      const b = boundsRef.current;
      if (!b) return;

      const viewportCenter = window.scrollY + (window.innerHeight || 800) * 0.5;
      let distanceRatio = 0;

      if (viewportCenter < b.vidTop) {
        distanceRatio = (b.vidTop - viewportCenter) / Math.max(1, b.vidTop - b.topCutoff);
      } else if (viewportCenter > b.vidBottom) {
        distanceRatio = (viewportCenter - b.vidBottom) / Math.max(1, b.bottomCutoff - b.vidBottom);
      } else {
        distanceRatio = 0;
      }

      const nextTarget = computeSpatialGain(distanceRatio);
      targetVolumeRef.current = nextTarget;
      const isNowInZone = distanceRatio < 1;
      const wasInZone = inZoneRef.current;
      inZoneRef.current = isNowInZone;

      if (isNowInZone && !wasInZone) {
        syncCanvasBackingSize();
        void attemptPlay(false);
      } else if (isNowInZone && video.paused && !userPausedRef.current) {
        void attemptPlay(false);
      }

      kickAudioRamp();
    };

    measureAcousticBounds();
    syncCanvasBackingSize();
    evaluateScrollAcoustics();

    let scrollScheduled = false;
    const onScrollPassive = () => {
      if (scrollScheduled) return;
      scrollScheduled = true;
      window.requestAnimationFrame(() => {
        scrollScheduled = false;
        evaluateScrollAcoustics();
      });
    };

    const onResize = () => {
      measureAcousticBounds();
      syncCanvasBackingSize();
      evaluateScrollAcoustics();
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            measureAcousticBounds();
            syncCanvasBackingSize();
          })
        : null;
    if (resizeObserver && document.body) {
      resizeObserver.observe(document.body);
    }

    window.addEventListener("scroll", onScrollPassive, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });

    return () => {
      disposed = true;
      window.removeEventListener("scroll", onScrollPassive);
      window.removeEventListener("resize", onResize);
      resizeObserver?.disconnect();
      video.removeEventListener("play", handlePlayEvent);
      video.removeEventListener("pause", handlePauseEvent);
      video.removeEventListener("loadeddata", handleLoadedData);
      if (audioRafId) window.cancelAnimationFrame(audioRafId);
      if (fallbackDrawRaf) window.cancelAnimationFrame(fallbackDrawRaf);
      if (rvfcHandle && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(rvfcHandle);
      }
      video.pause();
    };
  }, [attemptPlay, measureAcousticBounds]);

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      userPausedRef.current = false;
      void attemptPlay(true);
    } else {
      userPausedRef.current = true;
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleToggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    audioUnlockedRef.current = true;
    setNeedsAudioGesture(false);

    if (video.muted || userMutedRef.current) {
      userMutedRef.current = false;
      video.muted = false;
      const vol = clamp01(targetVolumeRef.current || 1);
      currentVolumeRef.current = vol;
      video.volume = vol;
      setVolumePct(Math.round(vol * 100));
      setIsMuted(false);
      if (video.paused && !userPausedRef.current) {
        void video.play().then(() => setIsPlaying(true)).catch(() => undefined);
      }
    } else {
      userMutedRef.current = true;
      video.muted = true;
      setIsMuted(true);
      setVolumePct(0);
    }
  };

  const handleFullscreen = () => {
    const target = frameWrapRef.current;
    if (!target) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (target.requestFullscreen) {
      void target.requestFullscreen().catch(() => undefined);
    }
  };

  return (
    <section
      id="demo-video"
      ref={sectionRef}
      className={styles.sectionRoot}
      aria-labelledby="demo-video-heading"
    >
      <div className={styles.container}>
        <header className={styles.sectionHeader}>
          <span className={styles.eyebrowPill}>
            <Sparkles size={12} aria-hidden="true" />
            <span>Product Walkthrough</span>
          </span>
          <h2 id="demo-video-heading" className={styles.sectionTitle}>
            See proxipilot in action
          </h2>
        </header>

        <div ref={frameWrapRef} className={styles.cinemaFrame}>
          {/* Isolated GPU-composited Canvas (decoupled from DOM scroll layout) */}
          <canvas
            ref={canvasRef}
            onClick={handleTogglePlay}
            className={styles.isolatedCanvas}
            aria-label="ProxiPilot product demo video"
          />

          {/* Offscreen hardware decoder source (never laid out or painted directly) */}
          <video
            ref={(el) => {
              videoRef.current = el as VideoWithRVFC | null;
            }}
            playsInline
            loop
            preload="none"
            className={styles.hiddenDecoderVideo}
            aria-hidden="true"
          />

          {!hasFirstFrame ? (
            <div className={styles.loadingOverlay} aria-hidden="true">
              <span className={styles.loadingOrb} />
            </div>
          ) : null}

          {/* Top-right Spatial Audio Prompt if browser blocked unmuted autoplay */}
          {needsAudioGesture && !isMuted ? (
            <button
              type="button"
              onClick={handleToggleMute}
              className={styles.enableSoundPill}
            >
              <Volume2 size={14} aria-hidden="true" />
              <span>Enable spatial sound</span>
            </button>
          ) : null}

          {/* Minimal Floating Cinema Controls Bar */}
          <div className={styles.controlsBar}>
            <button
              type="button"
              onClick={handleTogglePlay}
              className={styles.controlBtn}
              aria-label={isPlaying ? "Pause demo video" : "Play demo video"}
            >
              {isPlaying ? (
                <Pause size={15} aria-hidden="true" />
              ) : (
                <Play size={15} aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={handleToggleMute}
              className={styles.soundPillBtn}
              aria-label={isMuted ? "Unmute demo video" : "Mute demo video"}
            >
              {isMuted || volumePct === 0 ? (
                <VolumeX size={15} aria-hidden="true" />
              ) : (
                <Volume2 size={15} aria-hidden="true" />
              )}
              <span className={styles.audioMeter} aria-hidden="true">
                <span
                  className={styles.audioBar}
                  style={{
                    transform: `scaleY(${Math.max(0.2, (volumePct / 100) * 0.75)})`,
                  }}
                />
                <span
                  className={styles.audioBar}
                  style={{
                    transform: `scaleY(${Math.max(0.2, (volumePct / 100) * 1.0)})`,
                  }}
                />
                <span
                  className={styles.audioBar}
                  style={{
                    transform: `scaleY(${Math.max(0.2, (volumePct / 100) * 0.6)})`,
                  }}
                />
              </span>
              <span className={styles.volumeReadout}>
                {isMuted ? "Muted" : `${volumePct}%`}
              </span>
            </button>

            <button
              type="button"
              onClick={handleFullscreen}
              className={styles.controlBtn}
              style={{ marginLeft: "auto" }}
              aria-label="Toggle fullscreen"
            >
              <Maximize2 size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
