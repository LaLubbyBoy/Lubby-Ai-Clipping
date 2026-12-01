import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Film,
  Link2,
  Loader2,
  Lock,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  UploadCloud,
  Wand2,
} from 'lucide-react';
import type {
  IngestionJobState,
  IngestionStageStatus,
  SocialPlatform,
  SourcePlatform,
  VideoProject,
} from '../types';

interface CreateImportViewProps {
  onProjectCreated: (project: VideoProject) => void;
  defaultPlatform: SocialPlatform;
  pendingAutoUrl?: string | null;
  onConsumedPendingUrl?: () => void;
}

interface PlatformCapability {
  id: string;
  name: string;
  publicSupport: boolean;
  oauthConfigured: boolean;
  connected: boolean;
  missingEnvVars: string[];
}

const DURATION_PRESETS = [
  { id: '30-60', label: '30s – 60s', min: 30, max: 60 },
  { id: '30-90', label: '30s – 1m 30s', min: 30, max: 90 },
  { id: '45-90', label: '45s – 1m 30s', min: 45, max: 90 },
  { id: '60-90', label: '1m – 1m 30s', min: 60, max: 90 },
];

const PLATFORMS: SocialPlatform[] = [
  'TikTok',
  'Instagram Reels',
  'YouTube Shorts',
  'Facebook Reels',
  'LinkedIn',
  'X',
];

const DEFAULT_PIPELINE_STAGES: IngestionStageStatus[] = [
  { key: 'validating_link', label: 'Validating link', detail: 'Check URL syntax and safety', status: 'pending' },
  { key: 'identifying_platform', label: 'Identifying platform', detail: 'Classify direct video, social link, or webpage', status: 'pending' },
  { key: 'accessing_video', label: 'Accessing video', detail: 'Connect via platform adapter or API', status: 'pending' },
  { key: 'retrieving_source_video', label: 'Retrieving source video', detail: 'Download real video stream', status: 'pending' },
  { key: 'verifying_video', label: 'Verifying video', detail: 'Decode frames, check audio & generate source ID', status: 'pending' },
  { key: 'preparing_video', label: 'Preparing video', detail: 'Extract audio/frames for AI analysis', status: 'pending' },
  { key: 'analyzing_content', label: 'Analyzing content', detail: 'Detect compelling moments and timestamps', status: 'pending' },
  { key: 'generating_clips', label: 'Generating clips', detail: 'Calibrate lengths, hooks, and subtitles', status: 'pending' },
  { key: 'rendering_clips', label: 'Rendering clips', detail: 'Cut exact segments from source video', status: 'pending' },
  { key: 'validating_playback', label: 'Validating playback', detail: 'Verify every clip has frames, audio & sync', status: 'pending' },
  { key: 'ready_for_download', label: 'Ready for download', detail: 'Clips ready for preview & MP4/ZIP export', status: 'pending' },
];

interface VerifiedSourceMeta {
  uploadedFileKey: string;
  uploadedStreamUrl: string;
  sourceId: string;
  thumbnailUrl: string;
  durationSec: number;
  hasAudio: boolean;
  fileName: string;
}

function formatDurationLabel(sec: number): string {
  const whole = Math.max(0, Math.round(sec));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export const CreateImportView: React.FC<CreateImportViewProps> = ({
  onProjectCreated,
  defaultPlatform,
  pendingAutoUrl,
  onConsumedPendingUrl,
}) => {
  const [importMode, setImportMode] = useState<'url' | 'upload'>('url');
  const [sourceUrl, setSourceUrl] = useState('');
  const [title, setTitle] = useState('');

  const [targetClipCount, setTargetClipCount] = useState(12);
  const [durationPreset, setDurationPreset] = useState('30-90');
  const [targetPlatform, setTargetPlatform] = useState<SocialPlatform>(defaultPlatform);
  const [audienceNiche, setAudienceNiche] = useState('General Creators & Viewers');
  const [customInstructions, setCustomInstructions] = useState(
    'Extract standalone moments directly from the submitted source video with strong opening hooks and complete context.'
  );
  const [transcriptOrNotes, setTranscriptOrNotes] = useState('');

  // Upload state
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStatus, setUploadStatus] = useState<'idle' | 'uploading' | 'done' | 'error'>('idle');
  const [uploadedFileMeta, setUploadedFileMeta] = useState<VerifiedSourceMeta | null>(null);
  const lastFileRef = useRef<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Platform OAuth capability state
  const [platformCaps, setPlatformCaps] = useState<PlatformCapability[]>([]);

  // Real Backend Job Pipeline state
  const [autoClipOnPaste, setAutoClipOnPaste] = useState(true);
  const [isRunningJob, setIsRunningJob] = useState(false);
  const [jobState, setJobState] = useState<IngestionJobState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [missingCreds, setMissingCreds] = useState<string[]>([]);
  const [showUploadFallback, setShowUploadFallback] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const consumedUrlRef = useRef<string | null>(null);

  const fetchPlatformStatus = async () => {
    try {
      const resp = await fetch('/api/auth/platforms');
      if (resp.ok) {
        const data = (await resp.json()) as { platforms?: PlatformCapability[] };
        if (data.platforms) setPlatformCaps(data.platforms);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void fetchPlatformStatus();

    const handleOAuthMessage = (event: MessageEvent) => {
      const origin = event.origin;
      if (!origin.endsWith('.run.app') && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
        return;
      }
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        void fetchPlatformStatus();
      }
    };
    window.addEventListener('message', handleOAuthMessage);
    return () => {
      window.removeEventListener('message', handleOAuthMessage);
      eventSourceRef.current?.close();
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (pendingAutoUrl && consumedUrlRef.current !== pendingAutoUrl) {
      consumedUrlRef.current = pendingAutoUrl;
      setImportMode('url');
      setSourceUrl(pendingAutoUrl);
      setTitle('');
      onConsumedPendingUrl?.();
      void startIngestAndClipJob({ url: pendingAutoUrl });
    }
  }, [pendingAutoUrl]);

  const handleConnectPlatform = async (platformId: string) => {
    try {
      const resp = await fetch(`/api/auth/${encodeURIComponent(platformId)}/url`);
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        setErrorMessage(data.error || 'OAuth credentials are not configured for this platform.');
        return;
      }
      const popup = window.open(data.url, 'oauth_popup', 'width=600,height=700');
      if (!popup) {
        setErrorMessage('Please allow popups to connect your social platform account.');
      }
    } catch {
      setErrorMessage('Could not initiate platform sign-in.');
    }
  };

  const cleanupJobListeners = () => {
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const handleJobUpdate = (nextState: IngestionJobState) => {
    setJobState(nextState);
    if (nextState.sourceMeta && !uploadedFileMeta) {
      setUploadedFileMeta({
        uploadedFileKey: nextState.sourceMeta.uploadedFileKey,
        uploadedStreamUrl: nextState.sourceMeta.uploadedStreamUrl,
        sourceId: nextState.sourceMeta.sourceId,
        thumbnailUrl: nextState.sourceMeta.thumbnailUrl || '',
        durationSec: nextState.sourceMeta.durationSec,
        hasAudio: nextState.sourceMeta.hasAudio,
        fileName: nextState.sourceMeta.title,
      });
      if (!title.trim() && nextState.sourceMeta.title) {
        setTitle(nextState.sourceMeta.title);
      }
    }

    if (nextState.currentStage === 'ready_for_download' && nextState.project) {
      cleanupJobListeners();
      setIsRunningJob(false);
      onProjectCreated(nextState.project);
    } else if (nextState.currentStage === 'error') {
      cleanupJobListeners();
      setIsRunningJob(false);
      setErrorMessage(nextState.error || 'Failed to retrieve or clip video.');
      setMissingCreds(nextState.missingCredentials || []);
      setShowUploadFallback(true);
    }
  };

  const startIngestAndClipJob = async (override?: { url?: string }) => {
    cleanupJobListeners();
    setErrorMessage(null);
    setMissingCreds([]);
    setShowUploadFallback(false);

    const effectiveUrl = (override?.url ?? sourceUrl).trim();

    if (importMode === 'url' && !override?.url && !effectiveUrl) {
      setErrorMessage('Paste a social media link or direct video URL (.mp4, .mov, .webm) first.');
      return;
    }
    if (importMode === 'upload' && !override?.url && !uploadedFileMeta) {
      setErrorMessage('Please upload a playable video file first.');
      return;
    }

    const preset = DURATION_PRESETS.find((p) => p.id === durationPreset) || DURATION_PRESETS[1];
    setIsRunningJob(true);

    try {
      const bodyPayload =
        override?.url || importMode === 'url'
          ? {
              url: effectiveUrl,
              title: title.trim() || undefined,
              targetClipCount,
              minDurationSec: preset.min,
              maxDurationSec: preset.max,
              targetPlatform,
              audienceNiche,
              customInstructions,
              transcriptOrNotes,
            }
          : {
              uploadedFileKey: uploadedFileMeta?.uploadedFileKey,
              uploadedStreamUrl: uploadedFileMeta?.uploadedStreamUrl,
              sourceId: uploadedFileMeta?.sourceId,
              durationSec: uploadedFileMeta?.durationSec,
              thumbnailUrl: uploadedFileMeta?.thumbnailUrl,
              title: title.trim() || uploadedFileMeta?.fileName.replace(/\.[^.]+$/, ''),
              sourcePlatform: 'Direct Upload' as SourcePlatform,
              targetClipCount,
              minDurationSec: preset.min,
              maxDurationSec: preset.max,
              targetPlatform,
              audienceNiche,
              customInstructions,
              transcriptOrNotes,
            };

      const resp = await fetch('/api/ingest-and-clip', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(bodyPayload),
      });

      const initialJob = (await resp.json()) as IngestionJobState & { error?: string };
      if (!resp.ok || !initialJob.jobId) {
        throw new Error(initialJob.error || 'Could not start video clipping job.');
      }

      setJobState(initialJob);

      // Subscribe to live backend SSE stream
      const es = new EventSource(`/api/jobs/${encodeURIComponent(initialJob.jobId)}/stream`);
      eventSourceRef.current = es;

      es.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as IngestionJobState;
          handleJobUpdate(parsed);
        } catch {
          // ignore malformed event
        }
      };

      es.onerror = () => {
        es.close();
        eventSourceRef.current = null;
        // Fallback polling if SSE connection closes mid-job
        if (!pollTimerRef.current) {
          pollTimerRef.current = window.setInterval(async () => {
            try {
              const pResp = await fetch(`/api/jobs/${encodeURIComponent(initialJob.jobId)}`);
              if (pResp.ok) {
                const state = (await pResp.json()) as IngestionJobState;
                handleJobUpdate(state);
              }
            } catch {
              // ignore transient poll error
            }
          }, 900);
        }
      };
    } catch (err) {
      setIsRunningJob(false);
      setErrorMessage(err instanceof Error ? err.message : 'Failed to start clipping.');
      setShowUploadFallback(true);
    }
  };

  const handleUrlPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').trim();
    if (/^https?:\/\/\S+/i.test(pasted)) {
      e.preventDefault();
      setSourceUrl(pasted);
      setTitle('');
      if (autoClipOnPaste) {
        void startIngestAndClipJob({ url: pasted });
      }
    }
  };

  const startFileUpload = (file: File) => {
    lastFileRef.current = file;
    setErrorMessage(null);
    setMissingCreds([]);
    setShowUploadFallback(false);
    setUploadedFileMeta(null);
    setUploadStatus('uploading');
    setUploadProgress(0);
    setImportMode('upload');
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    }

    const formData = new FormData();
    formData.append('video', file);

    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        setUploadProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const res = JSON.parse(xhr.responseText) as VerifiedSourceMeta;
          setUploadedFileMeta(res);
          setUploadStatus('done');
          setUploadProgress(100);
        } catch {
          setUploadStatus('error');
          setErrorMessage('Invalid response received after video upload.');
        }
      } else {
        setUploadStatus('error');
        try {
          const errJson = JSON.parse(xhr.responseText) as { error?: string };
          setErrorMessage(errJson.error || 'Uploaded file could not be verified as a playable video.');
        } catch {
          setErrorMessage('Upload failed. Click Retry Upload to try again.');
        }
      }
    };

    xhr.onerror = () => {
      setUploadStatus('error');
      setErrorMessage('Network interruption during upload. Click Retry Upload to recover.');
    };

    xhr.open('POST', '/api/upload');
    xhr.send(formData);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) startFileUpload(file);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await startIngestAndClipJob();
  };

  const stagesToRender = jobState?.stages || DEFAULT_PIPELINE_STAGES;
  const completedCount = stagesToRender.filter((s) => s.status === 'done').length;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header Intro */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Import Video Link Or Upload Source File
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Paste a TikTok, Twitch, X, Vimeo, or direct MP4/MOV/WEBM video link—or upload a video file. Our backend retrieves, verifies, and clips your exact source video automatically.
          </p>
        </div>

        {/* Mode Switcher */}
        <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/60 shrink-0">
          <button
            type="button"
            onClick={() => {
              setImportMode('url');
              setErrorMessage(null);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              importMode === 'url'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            Social & Video Link
          </button>
          <button
            type="button"
            onClick={() => {
              setImportMode('upload');
              setErrorMessage(null);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              importMode === 'upload'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <UploadCloud className="w-3.5 h-3.5" />
            Upload Video File
          </button>
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="px-4 py-3.5 rounded-xl border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-sm text-red-800 dark:text-red-300 space-y-2"
        >
          <div className="flex items-start justify-between gap-4">
            <span className="inline-flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </span>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="text-xs font-medium underline shrink-0"
            >
              Dismiss
            </button>
          </div>

          {missingCreds.length > 0 && (
            <p className="text-xs font-mono text-red-700/90 dark:text-red-300/90 pl-6">
              Missing server credentials: {missingCreds.join(', ')}
            </p>
          )}

          {showUploadFallback && importMode === 'url' && (
            <div className="pl-6 pt-1">
              <button
                type="button"
                onClick={() => {
                  setImportMode('upload');
                  setErrorMessage(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 cursor-pointer"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                Upload Video File Directly Instead
              </button>
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleFormSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Video Ingestion & Source Verification */}
        <div className="lg:col-span-7 space-y-5">
          {importMode === 'url' ? (
            <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="social-url-input"
                    className="block text-sm font-medium text-slate-900 dark:text-slate-100"
                  >
                    Paste Social Media or Video URL
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoClipOnPaste}
                      onChange={(e) => setAutoClipOnPaste(e.target.checked)}
                      className="accent-amber-500 rounded"
                    />
                    <span>Auto-retrieve & start clipping on paste</span>
                  </label>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="social-url-input"
                    type="url"
                    value={sourceUrl}
                    onChange={(e) => setSourceUrl(e.target.value)}
                    onPaste={handleUrlPaste}
                    placeholder="Paste TikTok, Twitch, X, YouTube, Facebook, Instagram, Vimeo, or .mp4/.mov/.webm link..."
                    className="flex-1 px-3.5 py-2.5 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <button
                    type="submit"
                    disabled={isRunningJob || !sourceUrl.trim()}
                    className="px-4 py-2.5 text-xs font-bold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-55 text-slate-950 transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isRunningJob ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Processing...
                      </>
                    ) : (
                      'Start Clipping'
                    )}
                  </button>
                </div>
              </div>

              {/* Live Platform Adapter Capabilities & Optional OAuth Connections */}
              {platformCaps.length > 0 && (
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Backend Video Retrieval Adapters
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {platformCaps.map((cap) => (
                      <div
                        key={cap.id}
                        className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 dark:text-white truncate">
                            {cap.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {cap.connected
                              ? 'Authorized OAuth connected'
                              : cap.publicSupport
                                ? 'Public stream adapter active'
                                : cap.oauthConfigured
                                  ? 'OAuth sign-in available'
                                  : `Requires OAuth (${cap.missingEnvVars[0]})`}
                          </p>
                        </div>

                        {cap.oauthConfigured && !cap.connected && cap.id !== 'x' && (
                          <button
                            type="button"
                            onClick={() => handleConnectPlatform(cap.id)}
                            className="px-2.5 py-1 text-[11px] font-semibold rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 shrink-0 cursor-pointer"
                          >
                            Connect
                          </button>
                        )}
                        {!cap.oauthConfigured && !cap.publicSupport && (
                          <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        {(cap.connected || cap.publicSupport) && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Retrieved Source Preview (when available during job) */}
              {jobState?.sourceMeta && (
                <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                  <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-300 font-medium">
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      Source Verified ({jobState.platform} · {formatDurationLabel(jobState.sourceMeta.durationSec)})
                    </span>
                    <span className="font-mono text-[11px]">{jobState.sourceMeta.sourceId}</span>
                  </div>
                  <video
                    src={jobState.sourceMeta.uploadedStreamUrl}
                    poster={jobState.sourceMeta.thumbnailUrl || undefined}
                    controls
                    preload="metadata"
                    className="w-full aspect-video rounded-md bg-black object-contain"
                  />
                </div>
              )}
            </div>
          ) : (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
              className="p-6 rounded-xl bg-white dark:bg-slate-900 border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-amber-500/70 transition-colors text-center space-y-3"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) startFileUpload(f);
                }}
                className="hidden"
              />
              <div className="w-11 h-11 rounded-xl bg-amber-500/10 text-amber-500 flex items-center justify-center mx-auto">
                <UploadCloud className="w-6 h-6" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Drag and drop your source video file here
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  MP4, MOV, WEBM or MKV up to 2GB · Real FFmpeg segment extraction & optional captions
                </p>
              </div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-950 hover:opacity-90 transition-opacity cursor-pointer"
                >
                  Browse Video File
                </button>
                {uploadStatus === 'error' && lastFileRef.current && (
                  <button
                    type="button"
                    onClick={() => lastFileRef.current && startFileUpload(lastFileRef.current)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-amber-500 text-amber-600 dark:text-amber-400"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry Upload
                  </button>
                )}
              </div>

              {uploadStatus !== 'idle' && (
                <div className="pt-3 text-left max-w-md mx-auto">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="text-slate-700 dark:text-slate-300 truncate max-w-[220px]">
                      {uploadedFileMeta?.fileName || lastFileRef.current?.name}
                    </span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {uploadProgress}%
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-[width] duration-150 ${
                        uploadStatus === 'error' ? 'bg-red-500' : 'bg-amber-500'
                      }`}
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                  {uploadStatus === 'done' && uploadedFileMeta && (
                    <div className="mt-3 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                      <p className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5 font-medium">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        Source verified ({formatDurationLabel(uploadedFileMeta.durationSec)} ·{' '}
                        {uploadedFileMeta.hasAudio ? 'Audio + Video synced' : 'Video stream verified'})
                      </p>
                      <p className="text-[11px] font-mono text-emerald-700/80 dark:text-emerald-300/80">
                        Source ID: {uploadedFileMeta.sourceId}
                      </p>
                      <video
                        src={uploadedFileMeta.uploadedStreamUrl}
                        poster={uploadedFileMeta.thumbnailUrl || undefined}
                        controls
                        preload="metadata"
                        className="w-full aspect-video rounded-md bg-black object-contain"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Project Details & Context */}
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Video Title / Episode Name (Optional)
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Auto-detected from source link or filename"
                  className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Detected Duration
                </label>
                <div className="px-3 py-2 text-sm font-mono tabular-nums rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300">
                  {uploadedFileMeta
                    ? formatDurationLabel(uploadedFileMeta.durationSec)
                    : jobState?.sourceMeta
                      ? formatDurationLabel(jobState.sourceMeta.durationSec)
                      : 'Auto-detected'}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Transcript, Chapters, or Topic Context (Optional)
              </label>
              <textarea
                rows={3}
                value={transcriptOrNotes}
                onChange={(e) => setTranscriptOrNotes(e.target.value)}
                placeholder="Optional notes or timestamps to help guide moment selection from your source video..."
                className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Custom AI Clipping Instructions
              </label>
              <textarea
                rows={2}
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          </div>
        </div>

        {/* Right 5 Cols: Clipping Parameters & Real-Time Backend Stage Tracker */}
        <div className="lg:col-span-5 space-y-5">
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-amber-500" />
                Source Clipping Parameters
              </h2>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Up to 20 valid clips
              </span>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Max Clips to Extract
                </span>
                <span className="font-mono tabular-nums font-bold text-amber-600 dark:text-amber-400 text-sm">
                  Up to {targetClipCount} clips
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={20}
                step={1}
                value={targetClipCount}
                onChange={(e) => setTargetClipCount(Number(e.target.value))}
                className="w-full accent-amber-500 cursor-pointer"
              />
              <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-400 mt-1">
                <span>1</span>
                <span>10</span>
                <span>15</span>
                <span>20 (Max)</span>
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Target Clip Length (for long videos)
              </span>
              <div className="grid grid-cols-2 gap-2">
                {DURATION_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setDurationPreset(p.id)}
                    className={`px-3 py-2 text-xs font-mono tabular-nums rounded-lg border text-left transition-colors ${
                      durationPreset === p.id
                        ? 'border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Primary Platform Framing
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {PLATFORMS.map((plat) => (
                  <button
                    key={plat}
                    type="button"
                    onClick={() => setTargetPlatform(plat)}
                    className={`px-2.5 py-2 text-xs rounded-lg border transition-colors whitespace-nowrap truncate ${
                      targetPlatform === plat
                        ? 'border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    {plat}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Target Audience Niche
              </label>
              <input
                type="text"
                value={audienceNiche}
                onChange={(e) => setAudienceNiche(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            <button
              type="submit"
              disabled={
                isRunningJob ||
                (importMode === 'url' ? !sourceUrl.trim() : !uploadedFileMeta)
              }
              className="w-full py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 disabled:cursor-not-allowed text-slate-950 font-display font-bold text-sm transition-colors inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer"
            >
              {isRunningJob ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {stagesToRender.find((s) => s.status === 'active')?.label || 'Processing...'}
                </>
              ) : (
                <>
                  <Wand2 className="w-4 h-4" />
                  Start Clipping
                </>
              )}
            </button>
          </div>

          {/* Genuine Backend Processing Stages */}
          <div className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-amber-500" />
                Live Video Ingestion & Clipping Pipeline
              </h3>
              <span className="text-xs font-mono tabular-nums text-amber-500">
                {completedCount}/{stagesToRender.length}
              </span>
            </div>

            <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-1">
              {stagesToRender.map((stage) => {
                const isDone = stage.status === 'done';
                const isActive = stage.status === 'active';
                const isError = stage.status === 'error';
                return (
                  <div
                    key={stage.key}
                    className={`flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                      isActive
                        ? 'bg-amber-500/10 border border-amber-500/30 text-slate-900 dark:text-white'
                        : isError
                          ? 'bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300'
                          : isDone
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <span className="pt-0.5 shrink-0">
                      {isActive ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
                      ) : isDone ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                      ) : isError ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-red-500" />
                      ) : (
                        <Circle className="w-3.5 h-3.5 opacity-40" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold leading-tight">{stage.label}</p>
                      {stage.detail && (
                        <p className="text-[11px] opacity-80 mt-0.5 break-words">{stage.detail}</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
};
