import React from 'react';
import { BarChart3, FolderOpen, Palette, Plus, Trash2 } from 'lucide-react';
import type { BrandKitConfig, SocialPlatform, SubtitleStyleConfig, VideoProject } from '../types';

interface ProjectsAndBrandViewProps {
  mode: 'projects' | 'brand-analytics';
  projects: VideoProject[];
  activeProjectId: string;
  brandKit: BrandKitConfig;
  onSelectProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onUpdateBrandKit: (kit: BrandKitConfig) => void;
  onGoToCreate: () => void;
}

export const ProjectsAndBrandView: React.FC<ProjectsAndBrandViewProps> = ({
  mode,
  projects,
  activeProjectId,
  brandKit,
  onSelectProject,
  onDeleteProject,
  onUpdateBrandKit,
  onGoToCreate,
}) => {
  if (mode === 'projects') {
    return (
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
              Source Video Projects
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Manage your submitted videos and verified source-only clips.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToCreate}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 whitespace-nowrap shrink-0 cursor-pointer"
          >
            New Video Import
          </button>
        </div>

        {projects.length === 0 ? (
          <div className="py-16 text-center space-y-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <p className="text-base font-semibold text-slate-900 dark:text-white">
              No source video projects yet
            </p>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
              Upload a video file or paste an accessible video link to extract playable clips from your exact source footage.
            </p>
            <button
              type="button"
              onClick={onGoToCreate}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Import Source Video
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {projects.map((proj) => {
              const isCurrent = proj.id === activeProjectId;
              const previewVideoUrl = proj.clips[0]?.clipVideoUrl || proj.uploadedStreamUrl || '';
              return (
                <div
                  key={proj.id}
                  className={`rounded-xl bg-white dark:bg-slate-900 border overflow-hidden flex flex-col ${
                    isCurrent
                      ? 'border-amber-500 ring-1 ring-amber-500/40'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="relative aspect-video bg-slate-950">
                    {previewVideoUrl ? (
                      <video
                        src={previewVideoUrl}
                        poster={proj.thumbnailUrl || undefined}
                        muted
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-cover"
                      />
                    ) : proj.thumbnailUrl ? (
                      <img
                        src={proj.thumbnailUrl}
                        alt={proj.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : null}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent pointer-events-none" />
                    <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-xs text-white font-mono tabular-nums pointer-events-none">
                      <span>{proj.sourcePlatform}</span>
                      <span>{proj.durationLabel}</span>
                    </div>
                  </div>

                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 dark:text-white line-clamp-2">
                        {proj.title}
                      </h3>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                        {proj.summary}
                      </p>
                      <p className="mt-2 text-xs font-mono tabular-nums text-amber-600 dark:text-amber-400 font-semibold">
                        {proj.clips.length} verified clips · {proj.sourceId}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => onSelectProject(proj.id)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 hover:opacity-90 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Open Clips ({proj.clips.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteProject(proj.id)}
                        aria-label="Delete project"
                        className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-500 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Brand Kit & Performance View
  const publishedClips = projects.flatMap((p) => p.clips).filter((c) => c.performance);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          Brand Kit & Performance Learning Loop
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Configure your creator visual identity and review performance data across your clipped videos.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
            <Palette className="w-4 h-4 text-amber-500" />
            Creator Brand Kit
          </h2>

          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Channel / Studio Name
              </label>
              <input
                type="text"
                value={brandKit.brandName}
                onChange={(e) => onUpdateBrandKit({ ...brandKit, brandName: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default Bold Subtitle Preset
              </label>
              <select
                value={brandKit.defaultSubtitlePreset}
                onChange={(e) =>
                  onUpdateBrandKit({
                    ...brandKit,
                    defaultSubtitlePreset: e.target.value as SubtitleStyleConfig['preset'],
                  })
                }
                className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
              >
                <option value="bold-impact">Bold Impact Uppercase</option>
                <option value="karaoke-amber">Karaoke Highlight</option>
                <option value="high-contrast-box">High-Contrast Boxed</option>
                <option value="clean-studio">Clean Studio Minimal</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default Target Platform
              </label>
              <select
                value={brandKit.defaultPlatform}
                onChange={(e) =>
                  onUpdateBrandKit({
                    ...brandKit,
                    defaultPlatform: e.target.value as SocialPlatform,
                  })
                }
                className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
              >
                <option value="TikTok">TikTok</option>
                <option value="Instagram Reels">Instagram Reels</option>
                <option value="YouTube Shorts">YouTube Shorts</option>
                <option value="Facebook Reels">Facebook Reels</option>
                <option value="LinkedIn">LinkedIn</option>
                <option value="X">X</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Handle Watermark Text
              </label>
              <input
                type="text"
                value={brandKit.watermarkText}
                onChange={(e) => onUpdateBrandKit({ ...brandKit, watermarkText: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white"
              />
            </div>

            <label className="flex items-center justify-between pt-1 cursor-pointer">
              <span className="text-slate-700 dark:text-slate-300">
                Overlay Handle Watermark on Previews
              </span>
              <input
                type="checkbox"
                checked={brandKit.showWatermark}
                onChange={(e) =>
                  onUpdateBrandKit({ ...brandKit, showWatermark: e.target.checked })
                }
                className="accent-amber-500"
              />
            </label>
          </div>
        </div>

        <div className="lg:col-span-7 p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-amber-500" />
              Clipped Video Metrics
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Verified Source Exports
            </span>
          </div>

          {publishedClips.length === 0 ? (
            <div className="p-6 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
              No published performance stats recorded yet. Import a video and export clips to track performance over time.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Clip Title</th>
                    <th className="py-2 px-2 font-medium text-right">AI Score</th>
                    <th className="py-2 px-2 font-medium text-right">Views</th>
                    <th className="py-2 px-2 font-medium text-right">Completion</th>
                    <th className="py-2 pl-2 font-medium text-right">Shares</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {publishedClips.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-3">
                        <p className="font-semibold text-slate-900 dark:text-white truncate max-w-[240px]">
                          {c.title}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {c.performance?.publishedPlatform} · {c.durationSec}s
                        </p>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                        {c.overallScore}/100
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {c.performance?.views.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                        {c.performance?.completionRate}%
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {c.performance?.shares.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
