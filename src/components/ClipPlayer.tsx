import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { GeneratedClip, SubtitleSegment } from '../types';

interface ClipPlayerProps {
  clip: GeneratedClip;
  brandWatermark?: string;
  showWatermark?: boolean;
  externalTime?: number | null;
  onTimeUpdate?: (sec: number) => void;
}

function renderHighlightedText(
  segment: SubtitleSegment,
  uppercase: boolean,
  highlightColor: string
) {
  const display = uppercase ? segment.text.toUpperCase() : segment.text;
  const highlights = new Set(
    (segment.highlightWords || []).map((w) =>
      w.toLowerCase().replace(/[^a-z0-9']/g, '')
    )
  );

  return display.split(/\s+/).map((word, idx) => {
    const clean = word.toLowerCase().replace(/[^a-z0-9']/g, '');
    const isHit = highlights.has(clean);
    return (
      <span
        key={`${segment.id}-w-${idx}`}
        style={isHit ? { color: highlightColor } : undefined}
        className={isHit ? 'font-extrabold' : 'text-white font-extrabold'}
      >
        {word}{' '}
      </span>
    );
  });
}

export const ClipPlayer: React.FC<ClipPlayerProps> = ({
  clip,
  brandWatermark,
  showWatermark = false,
  externalTime,
  onTimeUpdate,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [showCaptions, setShowCaptions] = useState(clip.includeCaptions !== false);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState<number>(Math.max(4, clip.durationSec || 30));

  const videoRef = useRef<HTMLVideoElement | null>(null);

  const usingExtractedClip = Boolean(clip.clipVideoUrl);
  const playbackSrc = clip.clipVideoUrl || clip.sourceVideoUrl || '';
  const duration = Math.max(4, videoDuration || clip.durationSec || 30);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setPlaybackError(null);
    setShowCaptions(clip.includeCaptions !== false);
    setVideoDuration(Math.max(4, clip.durationSec || 30));
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = usingExtractedClip ? 0 : clip.startSec || 0;
    }
  }, [clip.id, clip.startSec, clip.durationSec, clip.includeCaptions, usingExtractedClip]);

  useEffect(() => {
    if (typeof externalTime === 'number' && !Number.isNaN(externalTime)) {
      const clamped = Math.max(0, Math.min(duration, externalTime));
      setCurrentTime(clamped);
      if (videoRef.current) {
        videoRef.current.currentTime = usingExtractedClip ? clamped : (clip.startSec || 0) + clamped;
      }
    }
  }, [externalTime, duration, usingExtractedClip, clip.startSec]);

  const activeSubtitle = useMemo(() => {
    const subs = clip.subtitles || [];
    return (
      subs.find((s) => currentTime >= s.startSec && currentTime <= s.endSec) ||
      null
    );
  }, [clip.subtitles, currentTime]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el || !playbackSrc) {
      setPlaybackError('Playable source video segment is unavailable.');
      return;
    }
    setPlaybackError(null);
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      if (!usingExtractedClip) {
        if (
          el.currentTime < (clip.startSec || 0) ||
          el.currentTime >= (clip.endSec || (clip.startSec || 0) + duration)
        ) {
          el.currentTime = clip.startSec || 0;
        }
      }
      el.play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          setIsPlaying(false);
          setPlaybackError('Browser could not start playback for this video stream.');
        });
    }
  };

  const handleVideoTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    if (usingExtractedClip) {
      setCurrentTime(el.currentTime);
      onTimeUpdate?.(el.currentTime);
    } else {
      const rel = el.currentTime - (clip.startSec || 0);
      if (rel >= duration) {
        el.currentTime = clip.startSec || 0;
        setCurrentTime(0);
        onTimeUpdate?.(0);
      } else if (rel >= 0) {
        setCurrentTime(rel);
        onTimeUpdate?.(rel);
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setCurrentTime(val);
    onTimeUpdate?.(val);
    if (videoRef.current) {
      videoRef.current.currentTime = usingExtractedClip ? val : (clip.startSec || 0) + val;
    }
  };

  const ratioClass =
    clip.edits?.aspectRatio === '1:1'
      ? 'aspect-square max-w-[360px]'
      : clip.edits?.aspectRatio === '16:9'
        ? 'aspect-video max-w-full'
        : 'aspect-[9/16] max-w-[310px]';

  const subtitlePositionClass =
    clip.subtitleStyle?.position === 'top'
      ? 'top-12'
      : clip.subtitleStyle?.position === 'center'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-16';

  const subtitleSizeClass =
    clip.subtitleStyle?.fontSize === 'xl'
      ? 'text-xl sm:text-2xl leading-tight'
      : clip.subtitleStyle?.fontSize === 'md'
        ? 'text-sm sm:text-base leading-snug'
        : 'text-lg sm:text-xl leading-tight';

  const subtitlePresetClass =
    clip.subtitleStyle?.preset === 'high-contrast-box'
      ? 'bg-black/85 px-3.5 py-2 rounded-lg border border-white/15 shadow-xl'
      : clip.subtitleStyle?.preset === 'clean-studio'
        ? 'bg-slate-950/70 backdrop-blur-sm px-3 py-1.5 rounded-md'
        : 'subtitle-stroke px-2';

  const formatSec = (s: number) => {
    const whole = Math.floor(s);
    const m = Math.floor(whole / 60);
    const sec = whole % 60;
    return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  };

  return (
    <div className="flex flex-col items-center w-full">
      {/* Aspect Frame */}
      <div
        className={`relative w-full ${ratioClass} mx-auto rounded-xl overflow-hidden bg-slate-950 border border-slate-800 shadow-sm select-none group`}
      >
        {playbackSrc ? (
          <video
            ref={videoRef}
            src={playbackSrc}
            poster={clip.thumbnailUrl || undefined}
            muted={isMuted}
            playsInline
            loop={usingExtractedClip}
            preload="metadata"
            onLoadedMetadata={() => {
              const el = videoRef.current;
              if (!el) return;
              if (usingExtractedClip && Number.isFinite(el.duration) && el.duration > 0) {
                setVideoDuration(el.duration);
              } else {
                el.currentTime = clip.startSec || 0;
              }
            }}
            onTimeUpdate={handleVideoTimeUpdate}
            onEnded={() => setIsPlaying(false)}
            onError={() => {
              setIsPlaying(false);
              setPlaybackError('Could not decode or play this source clip.');
            }}
            onClick={togglePlay}
            className="w-full h-full object-cover cursor-pointer bg-black"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-xs text-red-300 bg-slate-950">
            <AlertTriangle className="w-6 h-6 text-red-400 mb-2" />
            <span>No verified source video segment found for this clip.</span>
          </div>
        )}

        {/* Top Header Inside Frame */}
        <div className="absolute top-3 inset-x-3 flex items-center justify-between text-[11px] font-medium text-white/90 pointer-events-none">
          <span className="px-2 py-0.5 rounded bg-black/60 backdrop-blur-xs font-mono tabular-nums">
            {clip.edits?.aspectRatio || '9:16'} · {clip.startTime}–{clip.endTime}
          </span>
          {showWatermark && brandWatermark && (
            <span className="px-2 py-0.5 rounded bg-black/60 text-white/80 truncate max-w-[120px]">
              {brandWatermark}
            </span>
          )}
        </div>

        {/* Safe-Zone Guide Overlay */}
        {showSafeZone && (
          <div className="absolute inset-0 pointer-events-none border-2 border-dashed border-amber-400/50">
            <div className="absolute right-2 bottom-20 w-10 h-44 rounded-lg border border-dashed border-rose-400/70 bg-rose-500/10 flex items-center justify-center">
              <span className="text-[9px] text-rose-200 -rotate-90 whitespace-nowrap font-mono">
                UI ICONS
              </span>
            </div>
            <div className="absolute inset-x-3 bottom-2 h-12 rounded border border-dashed border-rose-400/70 bg-rose-500/10 flex items-center justify-center">
              <span className="text-[10px] text-rose-200 font-mono">
                PLATFORM CAPTION SAFE ZONE
              </span>
            </div>
          </div>
        )}

        {/* Optional Synchronized Captions Overlay */}
        {showCaptions && activeSubtitle && (
          <div
            className={`absolute inset-x-4 ${subtitlePositionClass} flex flex-col items-center text-center pointer-events-none z-10`}
          >
            {activeSubtitle.speaker && (
              <span className="mb-1 text-[10px] font-mono tracking-wide text-slate-200 bg-black/60 px-2 py-0.5 rounded">
                {activeSubtitle.speaker}
              </span>
            )}
            <p
              className={`font-display tracking-tight ${subtitleSizeClass} ${subtitlePresetClass} max-w-[95%]`}
            >
              {renderHighlightedText(
                activeSubtitle,
                clip.subtitleStyle?.uppercase ?? true,
                clip.subtitleStyle?.highlightColor || '#F59E0B'
              )}
            </p>
          </div>
        )}

        {/* Center Play Overlay when paused */}
        {playbackSrc && !isPlaying && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Play clip"
            className="absolute inset-0 flex items-center justify-center bg-black/20 hover:bg-black/30 transition-colors cursor-pointer"
          >
            <span className="w-12 h-12 rounded-full bg-amber-500 text-slate-950 flex items-center justify-center shadow-lg">
              <Play className="w-5 h-5 fill-current ml-0.5" />
            </span>
          </button>
        )}

        {/* Progress strip */}
        <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
          <div
            className="h-full bg-amber-500 transition-[width] duration-100"
            style={{ width: `${Math.min(100, (currentTime / duration) * 100)}%` }}
          />
        </div>
      </div>

      {playbackError && (
        <div className="w-full max-w-[360px] mt-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-500 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{playbackError}</span>
        </div>
      )}

      {/* Transport & Controls */}
      <div className="w-full max-w-[360px] mt-3 space-y-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 transition-colors cursor-pointer"
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setCurrentTime(0);
              onTimeUpdate?.(0);
              if (videoRef.current) {
                videoRef.current.currentTime = usingExtractedClip ? 0 : clip.startSec || 0;
              }
            }}
            className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
            aria-label="Restart clip"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <input
            type="range"
            min={0}
            max={duration}
            step={0.1}
            value={currentTime}
            onChange={handleSeek}
            aria-label="Seek clip timeline"
            className="flex-1 accent-amber-500 h-1.5 cursor-pointer"
          />

          <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
            {formatSec(currentTime)} / {formatSec(duration)}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{isMuted ? 'Muted' : clip.hasAudio ? 'Audio' : 'Silent'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowCaptions((c) => !c)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border transition-colors cursor-pointer ${
                showCaptions
                  ? 'border-amber-500 text-amber-600 dark:text-amber-400 bg-amber-500/10'
                  : 'border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Captions className="w-3.5 h-3.5" />
              <span>Captions</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSafeZone((s) => !s)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border transition-colors cursor-pointer ${
                showSafeZone
                  ? 'border-amber-500 text-amber-600 dark:text-amber-400 bg-amber-500/10'
                  : 'border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Safe</span>
            </button>
          </div>

          <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[11px]">
            <Maximize2 className="w-3 h-3" />
            {clip.edits?.aspectRatio || '9:16'}
          </span>
        </div>

        <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
          Source: {clip.sourceId} · Segment {clip.startTime}–{clip.endTime}
        </p>
      </div>
    </div>
  );
};
