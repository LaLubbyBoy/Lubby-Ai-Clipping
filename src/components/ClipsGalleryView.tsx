import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckSquare,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  FolderArchive,
  Link2,
  Loader2,
  Pause,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
} from 'lucide-react';
import type { BrandKitConfig, GeneratedClip, VideoProject } from '../types';
import { ClipPlayer } from './ClipPlayer';

interface InlineCardVisualProps {
  clip: GeneratedClip;
  isPlaying: boolean;
  isSelected: boolean;
  onTogglePlay: (e: React.MouseEvent) => void;
  onToggleSelect: (e: React.MouseEvent) => void;
  onEnded?: () => void;
}

const InlineCardVisual: React.FC<InlineCardVisualProps> = ({
  clip,
  isPlaying,
  isSelected,
  onTogglePlay,
  onToggleSelect,
  onEnded,
}) => {
  const [elapsed, setElapsed] = useState(0);
  const [videoDuration, setVideoDuration] = useState(Math.max(4, clip.durationSec || 30));
  const [videoError, setVideoError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const usingExtractedClip = Boolean(clip.clipVideoUrl);
  const playbackSrc = clip.clipVideoUrl || clip.sourceVideoUrl || '';
  const duration = Math.max(4, videoDuration || clip.durationSec || 30);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !playbackSrc) return;

    if (!isPlaying) {
      el.pause();
      return;
    }

    if (!usingExtractedClip) {
      if (
        el.currentTime < (clip.startSec || 0) ||
        el.currentTime >= (clip.endSec || (clip.startSec || 0) + duration)
      ) {
        el.currentTime = clip.startSec || 0;
      }
    }

    el.play().catch(() => {
      setVideoError('Browser could not start playback.');
    });
  }, [isPlaying, playbackSrc, usingExtractedClip, clip.startSec, clip.endSec, duration]);

  const activeSub = useMemo(() => {
    if (clip.includeCaptions === false) return null;
    const subs = clip.subtitles || [];
    return (
      subs.find((s) => elapsed >= s.startSec && elapsed <= s.endSec) ||
      null
    );
  }, [clip.subtitles, clip.includeCaptions, elapsed]);

  const formatSec = (s: number) => {
    const whole = Math.floor(s);
    return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
  };

  return (
    <div className="relative aspect-video bg-black overflow-hidden select-none">
      {playbackSrc && !videoError ? (
        <video
          ref={videoRef}
          src={playbackSrc}
          poster={clip.thumbnailUrl || undefined}
          muted
          playsInline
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
          onTimeUpdate={() => {
            const el = videoRef.current;
            if (!el) return;
            if (usingExtractedClip) {
              setElapsed(el.currentTime);
            } else {
              const rel = el.currentTime - (clip.startSec || 0);
              if (rel >= duration) {
                el.currentTime = clip.startSec || 0;
                setElapsed(0);
                onEnded?.();
              } else if (rel >= 0) {
                setElapsed(rel);
              }
            }
          }}
          onEnded={() => {
            setElapsed(0);
            onEnded?.();
          }}
          onError={() => {
            setVideoError('Could not load source clip frames.');
          }}
          className="w-full h-full object-cover bg-black"
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-xs text-red-300 bg-slate-950">
          <AlertTriangle className="w-5 h-5 text-red-400 mb-1.5" />
          <span>{videoError || 'Source video segment unavailable.'}</span>
        </div>
      )}

      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/30 pointer-events-none" />

      {/* Checkbox Select Button */}
      <button
        type="button"
        onClick={onToggleSelect}
        aria-label={isSelected ? 'Deselect clip' : 'Select clip for batch download'}
        className={`absolute top-2.5 left-2.5 z-10 w-7 h-7 rounded-md flex items-center justify-center border transition-colors cursor-pointer ${
          isSelected
            ? 'bg-amber-500 border-amber-400 text-slate-950'
            : 'bg-black/60 border-white/25 text-white hover:bg-black/80'
        }`}
      >
        {isSelected ? <Check className="w-4 h-4 stroke-[3]" /> : null}
      </button>

      {/* Play / Pause Button Directly on Every Clip Card */}
      {playbackSrc && !videoError && (
        <button
          type="button"
          onClick={onTogglePlay}
          aria-label={isPlaying ? 'Pause clip preview' : 'Play clip preview'}
          className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 w-11 h-11 rounded-full flex items-center justify-center shadow-lg transition-all cursor-pointer ${
            isPlaying
              ? 'bg-black/65 text-white opacity-0 hover:opacity-100 focus:opacity-100'
              : 'bg-amber-500/95 hover:bg-amber-400 text-slate-950'
          }`}
        >
          {isPlaying ? (
            <Pause className="w-4 h-4 fill-current" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>
      )}

      {/* Viral Score + Timer */}
      <div className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5 pointer-events-none">
        {isPlaying && (
          <div className="flex items-center px-1.5 py-0.5 rounded bg-black/75">
            <span className="text-[10px] font-mono tabular-nums text-white leading-none">
              {formatSec(elapsed)}
            </span>
          </div>
        )}
        <div className="px-2 py-0.5 rounded bg-black/75 text-white text-xs font-mono tabular-nums font-semibold">
          {clip.overallScore}/100
        </div>
      </div>

      {/* Optional Synchronized Bold Subtitle Line */}
      {activeSub && (
        <div className="absolute inset-x-3 bottom-2.5 text-center pointer-events-none z-10">
          <p className="font-display font-extrabold text-xs uppercase tracking-tight text-white subtitle-stroke line-clamp-2">
            {activeSub.text}
          </p>
        </div>
      )}

      {/* Live Playback Progress Bar */}
      <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20 z-10 pointer-events-none">
        <div
          className="h-full bg-amber-500 transition-[width] duration-100"
          style={{ width: `${Math.min(100, (elapsed / duration) * 100)}%` }}
        />
      </div>
    </div>
  );
};

interface ClipsGalleryViewProps {
  project: VideoProject;
  brandKit: BrandKitConfig;
  selectedClipIds: string[];
  onToggleSelectClip: (clipId: string) => void;
  onSelectAllClips: () => void;
  onClearSelection: () => void;
  onOpenEditor: (clip: GeneratedClip) => void;
  onUpdateClip: (clip: GeneratedClip) => void;
  onQuickPasteUrl: (url: string) => void;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const ClipsGalleryView: React.FC<ClipsGalleryViewProps> = ({
  project,
  brandKit,
  selectedClipIds,
  onToggleSelectClip,
  onSelectAllClips,
  onClearSelection,
  onOpenEditor,
  onUpdateClip,
  onQuickPasteUrl,
}) => {
  const [quickLinkInput, setQuickLinkInput] = useState('');
  const [activeClipId, setActiveClipId] = useState<string>(
    project.clips[0]?.id || ''
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'score' | 'duration' | 'timeline'>('score');
  const [platformFilter, setPlatformFilter] = useState<string>('All');

  const [downloadingClipId, setDownloadingClipId] = useState<string | null>(null);
  const [playingCardId, setPlayingCardId] = useState<string | null>(null);
  const [autoPlayAll, setAutoPlayAll] = useState(false);
  const [batchStatus, setBatchStatus] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filteredClips = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = project.clips.filter((c) => {
      if (platformFilter !== 'All' && c.targetPlatform !== platformFilter) {
        return false;
      }
      if (!q) return true;
      const inTitle = c.title.toLowerCase().includes(q);
      const inMoment = c.momentType.toLowerCase().includes(q);
      const inSubs = c.subtitles.some((s) => s.text.toLowerCase().includes(q));
      return inTitle || inMoment || inSubs;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'duration') return b.durationSec - a.durationSec;
      if (sortBy === 'timeline') return a.startSec - b.startSec;
      return b.overallScore - a.overallScore;
    });
  }, [project.clips, searchQuery, sortBy, platformFilter]);

  const activeClip = useMemo(() => {
    return (
      project.clips.find((c) => c.id === activeClipId) ||
      filteredClips[0] ||
      project.clips[0] ||
      null
    );
  }, [project.clips, activeClipId, filteredClips]);

  const allSelected =
    project.clips.length > 0 && selectedClipIds.length === project.clips.length;

  const handleDownloadSingleClip = async (clip: GeneratedClip) => {
    setDownloadError(null);
    setDownloadingClipId(clip.id);
    try {
      const resp = await fetch('/api/render-clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clip }),
      });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Could not render MP4 clip.');
      }
      const blob = await resp.blob();
      const safeName = clip.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
      triggerBlobDownload(blob, `${safeName}_${clip.durationSec}s.mp4`);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingClipId(null);
    }
  };

  const handleBatchDownload = async (clipsToExport: GeneratedClip[], label: string) => {
    if (clipsToExport.length === 0) return;
    if (clipsToExport.length === 1) {
      await handleDownloadSingleClip(clipsToExport[0]);
      return;
    }

    setDownloadError(null);
    setBatchStatus(`Rendering ${clipsToExport.length} source-verified clipped videos...`);
    try {
      const resp = await fetch('/api/export-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clips: clipsToExport,
          archiveName: `${project.title.slice(0, 28)}_${label}`,
        }),
      });
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Batch export failed.');
      }
      const blob = await resp.blob();
      triggerBlobDownload(
        blob,
        `LALUBBYCLIPPER_${label}_${clipsToExport.length}_clips.zip`
      );
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Batch export failed.');
    } finally {
      setBatchStatus(null);
    }
  };

  const handleDownloadSrt = (clip: GeneratedClip) => {
    const formatTime = (sec: number) => {
      const clamped = Math.max(0, sec);
      const h = Math.floor(clamped / 3600);
      const m = Math.floor((clamped % 3600) / 60);
      const s = Math.floor(clamped % 60);
      const ms = Math.floor((clamped - Math.floor(clamped)) * 1000);
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
    };
    const srt = clip.subtitles
      .map((s, i) => `${i + 1}\n${formatTime(s.startSec)} --> ${formatTime(s.endSec)}\n${s.text}\n`)
      .join('\n');
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, `${clip.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40)}.srt`);
  };

  const handleCopyText = (text: string, id: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  if (project.clips.length === 0) {
    return (
      <div className="max-w-3xl mx-auto py-16 text-center space-y-3">
        <p className="text-lg font-semibold text-slate-900 dark:text-white">
          No verified clipped videos generated for this project yet.
        </p>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Use Create & Import to upload a video file or paste an accessible video link.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Quick Paste Accessible Video Link Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = quickLinkInput.trim();
          if (trimmed && /^https?:\/\//i.test(trimmed)) {
            onQuickPasteUrl(trimmed);
            setQuickLinkInput('');
          }
        }}
        className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
      >
        <div className="flex items-center gap-2 flex-1 min-w-0 px-2">
          <Link2 className="w-4 h-4 text-amber-500 shrink-0" />
          <input
            type="url"
            value={quickLinkInput}
            onChange={(e) => setQuickLinkInput(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text').trim();
              if (/^https?:\/\/\S+/i.test(pasted)) {
                e.preventDefault();
                onQuickPasteUrl(pasted);
                setQuickLinkInput('');
              }
            }}
            placeholder="Paste a social media video link (TikTok, Twitch, X) or direct video URL (.mp4, .mov, .webm)..."
            aria-label="Paste video link to open and clip"
            className="w-full py-1.5 text-xs sm:text-sm bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={!/^https?:\/\/\S+/i.test(quickLinkInput.trim())}
          className="px-4 py-2 text-xs font-bold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-slate-950 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Open Link & Clip
        </button>
      </form>

      {/* Project Header + Download All / Download Selected Action Bar */}
      <div className="p-4 sm:p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{project.sourcePlatform}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{project.durationLabel} source</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200">
              {project.clips.length} verified clips
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 font-mono text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" />
              {project.sourceId}
            </span>
            {project.sourceUrl && /^https?:\/\//i.test(project.sourceUrl) && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  href={project.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 hover:underline font-medium"
                >
                  <ExternalLink className="w-3 h-3" />
                  Open Source
                </a>
              </>
            )}
          </div>
          <h1 className="mt-1 text-lg sm:text-xl font-bold text-slate-900 dark:text-white truncate">
            {project.title}
          </h1>
        </div>

        {/* Batch Download Controls */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={allSelected ? onClearSelection : onSelectAllClips}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {allSelected ? (
              <CheckSquare className="w-3.5 h-3.5 text-amber-500" />
            ) : (
              <Square className="w-3.5 h-3.5" />
            )}
            {allSelected ? 'Deselect All' : `Select All (${project.clips.length})`}
          </button>

          <button
            type="button"
            disabled={selectedClipIds.length === 0 || Boolean(batchStatus)}
            onClick={() =>
              handleBatchDownload(
                project.clips.filter((c) => selectedClipIds.includes(c.id)),
                'selected'
              )
            }
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-amber-500/70 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-45 text-amber-700 dark:text-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download Selected ({selectedClipIds.length})
          </button>

          <button
            type="button"
            disabled={Boolean(batchStatus)}
            onClick={() => handleBatchDownload(project.clips, 'all_clips')}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 transition-colors whitespace-nowrap shrink-0 shadow-xs cursor-pointer"
          >
            {batchStatus ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FolderArchive className="w-3.5 h-3.5" />
            )}
            Download All Clipped Videos ({project.clips.length})
          </button>
        </div>
      </div>

      {(batchStatus || downloadError) && (
        <div
          className={`px-4 py-3 rounded-lg text-xs font-medium flex items-center justify-between gap-3 ${
            downloadError
              ? 'bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
              : 'bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            {batchStatus && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {downloadError || batchStatus}
          </span>
          {downloadError && (
            <button
              type="button"
              onClick={() => setDownloadError(null)}
              className="underline"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Search, Platform Filter & Sort Strip */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search clips by title, topic, or spoken subtitle text..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (autoPlayAll || playingCardId) {
                setAutoPlayAll(false);
                setPlayingCardId(null);
              } else if (filteredClips[0]) {
                setAutoPlayAll(true);
                setPlayingCardId(filteredClips[0].id);
                setActiveClipId(filteredClips[0].id);
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
              autoPlayAll || playingCardId
                ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-amber-500/60'
            }`}
          >
            {autoPlayAll || playingCardId ? (
              <>
                <Pause className="w-3.5 h-3.5" />
                Stop Preview
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                Play All Clips
              </>
            )}
          </button>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            {['All', 'TikTok', 'Instagram Reels', 'YouTube Shorts', 'Facebook Reels'].map(
              (plat) => (
                <button
                  key={plat}
                  type="button"
                  onClick={() => setPlatformFilter(plat)}
                  className={`px-2.5 py-1 text-xs rounded-md transition-colors whitespace-nowrap ${
                    platformFilter === plat
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {plat}
                </button>
              )
            )}
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'score' | 'duration' | 'timeline')}
            aria-label="Sort clipped videos"
            className="px-3 py-1.5 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200"
          >
            <option value="score">Sort: Highest Viral Score</option>
            <option value="duration">Sort: Longest Duration</option>
            <option value="timeline">Sort: Video Timeline Order</option>
          </select>
        </div>
      </div>

      {/* Main Split: All Clipped Videos Grid (7 cols) + Active Player (5 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {filteredClips.map((clip, clipIdx) => {
            const isSelected = selectedClipIds.includes(clip.id);
            const isActive = activeClip?.id === clip.id;
            const isDownloading = downloadingClipId === clip.id;
            const isCardPlaying = playingCardId === clip.id;

            return (
              <div
                key={clip.id}
                onClick={() => setActiveClipId(clip.id)}
                className={`rounded-xl bg-white dark:bg-slate-900 border transition-colors cursor-pointer overflow-hidden flex flex-col ${
                  isActive
                    ? 'border-amber-500 ring-1 ring-amber-500/40'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <InlineCardVisual
                  clip={clip}
                  isPlaying={isCardPlaying}
                  isSelected={isSelected}
                  onToggleSelect={(e) => {
                    e.stopPropagation();
                    onToggleSelectClip(clip.id);
                  }}
                  onTogglePlay={(e) => {
                    e.stopPropagation();
                    setActiveClipId(clip.id);
                    if (isCardPlaying) {
                      setAutoPlayAll(false);
                      setPlayingCardId(null);
                    } else {
                      setPlayingCardId(clip.id);
                    }
                  }}
                  onEnded={() => {
                    if (autoPlayAll) {
                      const nextClip = filteredClips[(clipIdx + 1) % filteredClips.length];
                      if (nextClip) {
                        setPlayingCardId(nextClip.id);
                        setActiveClipId(nextClip.id);
                      }
                    } else {
                      setPlayingCardId(null);
                    }
                  }}
                />

                {/* Card Body */}
                <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      <span className="font-semibold text-amber-600 dark:text-amber-400">
                        #{clip.rank}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{clip.durationSec}s</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {clip.startTime}–{clip.endTime}
                      </span>
                    </div>

                    <h3 className="mt-1 text-sm font-semibold text-slate-900 dark:text-white leading-snug line-clamp-2">
                      {clip.title}
                    </h3>

                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">
                      {clip.momentType} · {clip.targetPlatform} · {clip.sourceId}
                    </p>
                  </div>

                  {/* Card Actions */}
                  <div className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveClipId(clip.id);
                        if (isCardPlaying) {
                          setAutoPlayAll(false);
                          setPlayingCardId(null);
                        } else {
                          setPlayingCardId(clip.id);
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-amber-500/60 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {isCardPlaying ? (
                        <Pause className="w-3.5 h-3.5" />
                      ) : (
                        <Play className="w-3.5 h-3.5 fill-current" />
                      )}
                      {isCardPlaying ? 'Pause' : 'Play'}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDownloadSingleClip(clip);
                      }}
                      disabled={isDownloading}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {isDownloading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {isDownloading ? 'Rendering...' : 'MP4'}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenEditor(clip);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Edit
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Right Sticky Live Player & Source Verification Inspector */}
        {activeClip && (
          <div className="xl:col-span-5 xl:sticky xl:top-5 space-y-4 p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="min-w-0">
                <p className="text-xs font-mono tabular-nums text-amber-600 dark:text-amber-400 font-semibold">
                  Clip #{activeClip.rank} · Viral Score {activeClip.overallScore}/100
                </p>
                <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                  {activeClip.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onOpenEditor(activeClip)}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Open Studio Editor
              </button>
            </div>

            <ClipPlayer
              clip={activeClip}
              brandWatermark={brandKit.watermarkText}
              showWatermark={brandKit.showWatermark}
            />

            {/* Hook Variations */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  3 Opening Hook Variations
                </span>
                <span className="text-slate-500 dark:text-slate-400">Title & caption framing</span>
              </div>
              <div className="space-y-1.5">
                {activeClip.hookVariations.map((hook, idx) => (
                  <button
                    key={hook.style}
                    type="button"
                    onClick={() =>
                      onUpdateClip({ ...activeClip, activeHookIndex: idx })
                    }
                    className={`w-full text-left p-2.5 rounded-lg border text-xs transition-colors ${
                      activeClip.activeHookIndex === idx
                        ? 'border-amber-500 bg-amber-500/10 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[11px] mb-0.5">
                      <span className="font-semibold text-amber-600 dark:text-amber-400">
                        Hook {String.fromCharCode(65 + idx)} — {hook.style}
                      </span>
                      <span className="tabular-nums text-slate-500">{hook.score}/100</span>
                    </div>
                    <p className="leading-snug">{hook.text}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Complete Story Breakdown */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
              <p className="font-semibold text-slate-900 dark:text-white">
                Extracted Segment Summary
              </p>
              <div className="space-y-1.5 text-slate-600 dark:text-slate-400">
                <p>
                  <strong className="text-slate-900 dark:text-slate-200">Hook:</strong>{' '}
                  {activeClip.storyStructure.hook}
                </p>
                <p>
                  <strong className="text-slate-900 dark:text-slate-200">Context:</strong>{' '}
                  {activeClip.storyStructure.context}
                </p>
                <p>
                  <strong className="text-slate-900 dark:text-slate-200">Core:</strong>{' '}
                  {activeClip.storyStructure.mainContent}
                </p>
                <p>
                  <strong className="text-slate-900 dark:text-slate-200">Payoff:</strong>{' '}
                  {activeClip.storyStructure.payoff}
                </p>
              </div>
            </div>

            {/* 8-Dimension Weighted Scoring */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">
                8-Criteria Viral Quality Breakdown
              </p>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                {[
                  { label: 'Hook Strength (20%)', val: activeClip.scoreBreakdown.hookStrength },
                  { label: 'Retention (20%)', val: activeClip.scoreBreakdown.retentionPotential },
                  { label: 'Story Arc (15%)', val: activeClip.scoreBreakdown.storyCompleteness },
                  { label: 'Emotion (10%)', val: activeClip.scoreBreakdown.emotionalImpact },
                  { label: 'Shareability (10%)', val: activeClip.scoreBreakdown.shareability },
                  { label: 'Relevance (10%)', val: activeClip.scoreBreakdown.audienceRelevance },
                  { label: 'Value (10%)', val: activeClip.scoreBreakdown.contentValue },
                  { label: 'Audio/Video (5%)', val: activeClip.scoreBreakdown.visualAudioQuality },
                ].map((metric) => (
                  <div key={metric.label}>
                    <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-0.5">
                      <span>{metric.label}</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-200">
                        {metric.val}
                      </span>
                    </div>
                    <div className="h-1 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-amber-500"
                        style={{ width: `${metric.val}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Publishing Caption, Hashtags & Export Actions */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-900 dark:text-white">
                  Social Publishing Pack ({activeClip.targetPlatform})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyText(
                      `${activeClip.title}\n\n${activeClip.caption}\n\n${activeClip.hashtags.join(' ')}`,
                      activeClip.id
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400 hover:underline"
                >
                  {copiedId === activeClip.id ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Caption & Tags
                    </>
                  )}
                </button>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {activeClip.caption} ·{' '}
                <span className="text-slate-500 dark:text-slate-400">
                  {activeClip.hashtags.join(' ')}
                </span>
              </p>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleDownloadSingleClip(activeClip)}
                  disabled={downloadingClipId === activeClip.id}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 hover:opacity-90 transition-opacity cursor-pointer"
                >
                  {downloadingClipId === activeClip.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  Download Verified MP4
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadSrt(activeClip)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  .SRT
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
