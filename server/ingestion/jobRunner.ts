import crypto from 'crypto';
import { EventEmitter } from 'events';
import type {
  AnalyzeRequestPayload,
  IngestionJobState,
  IngestionStageKey,
  IngestionStageStatus,
  SocialPlatform,
  SourcePlatform,
} from '../../src/types.ts';
import { retrieveVideoFromUrl, type PlatformTokens } from './adapters.ts';
import { executeSourceClippingPipeline, extractFriendlyErrorMessage } from './clipPipeline.ts';

const STAGE_DEFINITIONS: Array<{ key: IngestionStageKey; label: string }> = [
  { key: 'validating_link', label: 'Validating link' },
  { key: 'identifying_platform', label: 'Identifying platform' },
  { key: 'accessing_video', label: 'Accessing video' },
  { key: 'retrieving_source_video', label: 'Retrieving source video' },
  { key: 'verifying_video', label: 'Verifying video' },
  { key: 'preparing_video', label: 'Preparing video' },
  { key: 'analyzing_content', label: 'Analyzing content' },
  { key: 'generating_clips', label: 'Generating clips' },
  { key: 'rendering_clips', label: 'Rendering clips' },
  { key: 'validating_playback', label: 'Validating playback' },
  { key: 'ready_for_download', label: 'Ready for download' },
];

const jobs = new Map<string, IngestionJobState>();
const jobEmitter = new EventEmitter();
jobEmitter.setMaxListeners(100);

function createInitialStages(): IngestionStageStatus[] {
  return STAGE_DEFINITIONS.map((s) => ({
    key: s.key,
    label: s.label,
    detail: '',
    status: 'pending',
  }));
}

function advanceStage(job: IngestionJobState, stage: IngestionStageKey, detail: string) {
  const now = new Date().toISOString();
  const targetIdx = job.stages.findIndex((s) => s.key === stage);
  job.currentStage = stage;

  if (targetIdx >= 0) {
    for (let i = 0; i < job.stages.length; i++) {
      if (i < targetIdx) {
        if (job.stages[i].status !== 'done') {
          job.stages[i].status = 'done';
          job.stages[i].updatedAt = now;
        }
      } else if (i === targetIdx) {
        job.stages[i].status = stage === 'ready_for_download' ? 'done' : 'active';
        job.stages[i].detail = detail;
        job.stages[i].updatedAt = now;
      }
    }
  }
  jobEmitter.emit(job.jobId, structuredClone(job));
}

function failJob(
  job: IngestionJobState,
  error: string,
  extra?: { errorCode?: string; requiresAuth?: boolean; missingCredentials?: string[] }
) {
  const now = new Date().toISOString();
  const activeIdx = job.stages.findIndex((s) => s.status === 'active');
  if (activeIdx >= 0) {
    job.stages[activeIdx].status = 'error';
    job.stages[activeIdx].detail = error;
    job.stages[activeIdx].updatedAt = now;
  } else if (job.stages[0]) {
    job.stages[0].status = 'error';
    job.stages[0].detail = error;
    job.stages[0].updatedAt = now;
  }
  job.currentStage = 'error';
  job.error = error;
  job.errorCode = extra?.errorCode;
  job.requiresAuth = extra?.requiresAuth;
  job.missingCredentials = extra?.missingCredentials;
  jobEmitter.emit(job.jobId, structuredClone(job));
}

export interface StartIngestAndClipInput {
  url?: string;
  uploadedFileKey?: string;
  uploadedStreamUrl?: string;
  sourceId?: string;
  durationSec?: number;
  thumbnailUrl?: string;
  title?: string;
  sourcePlatform?: SourcePlatform;
  targetClipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  targetPlatform: SocialPlatform;
  audienceNiche: string;
  customInstructions: string;
  transcriptOrNotes: string;
  tokens?: PlatformTokens;
}

export function startIngestionAndClippingJob(input: StartIngestAndClipInput): IngestionJobState {
  const jobId = `job-${crypto.randomUUID().slice(0, 10)}`;
  const job: IngestionJobState = {
    jobId,
    url: input.url || '',
    currentStage: input.uploadedFileKey ? 'preparing_video' : 'validating_link',
    stages: createInitialStages(),
  };

  jobs.set(jobId, job);

  // Clean old completed jobs (> 1 hour)
  if (jobs.size > 100) {
    const firstKey = jobs.keys().next().value;
    if (firstKey) jobs.delete(firstKey);
  }

  void (async () => {
    try {
      let analyzePayload: AnalyzeRequestPayload;

      if (input.uploadedFileKey && input.sourceId) {
        // Already uploaded & verified local video file: mark URL retrieval stages done immediately
        advanceStage(job, 'verifying_video', 'Uploaded source video verified.');
        analyzePayload = {
          sourceId: input.sourceId,
          title: input.title?.trim() || 'Uploaded Source Video',
          sourceUrl: '',
          sourcePlatform: input.sourcePlatform || 'Direct Upload',
          durationSec: input.durationSec || 60,
          targetClipCount: input.targetClipCount,
          minDurationSec: input.minDurationSec,
          maxDurationSec: input.maxDurationSec,
          targetPlatform: input.targetPlatform,
          audienceNiche: input.audienceNiche,
          customInstructions: input.customInstructions,
          transcriptOrNotes: input.transcriptOrNotes,
          uploadedFileKey: input.uploadedFileKey,
          uploadedStreamUrl: input.uploadedStreamUrl || `/api/media/${input.uploadedFileKey}`,
          thumbnailUrl: input.thumbnailUrl,
        };
      } else if (input.url) {
        const retrieved = await retrieveVideoFromUrl(
          input.url,
          input.tokens || {},
          (stage, detail) => advanceStage(job, stage, detail)
        );

        job.classification = retrieved.classification;
        job.platform = retrieved.platform;
        job.retrievalMethod = retrieved.retrievalMethod;

        if (!retrieved.ok || !retrieved.uploadedFileKey || !retrieved.sourceId) {
          failJob(
            job,
            retrieved.errorMessage || 'Could not retrieve playable video from URL.',
            {
              errorCode: retrieved.errorCode,
              requiresAuth: retrieved.requiresAuth,
              missingCredentials: retrieved.missingCredentials,
            }
          );
          return;
        }

        job.sourceMeta = {
          sourceId: retrieved.sourceId,
          uploadedFileKey: retrieved.uploadedFileKey,
          uploadedStreamUrl: retrieved.uploadedStreamUrl || `/api/media/${retrieved.uploadedFileKey}`,
          thumbnailUrl: retrieved.thumbnailUrl,
          durationSec: retrieved.durationSec,
          hasAudio: retrieved.hasAudio,
          title: retrieved.title,
          author: retrieved.author,
        };

        analyzePayload = {
          sourceId: retrieved.sourceId,
          title: input.title?.trim() || retrieved.title,
          sourceUrl: retrieved.url,
          sourcePlatform: retrieved.platform,
          durationSec: retrieved.durationSec,
          targetClipCount: input.targetClipCount,
          minDurationSec: input.minDurationSec,
          maxDurationSec: input.maxDurationSec,
          targetPlatform: input.targetPlatform,
          audienceNiche: input.audienceNiche,
          customInstructions: input.customInstructions,
          transcriptOrNotes: input.transcriptOrNotes.trim() || retrieved.description || '',
          uploadedFileKey: retrieved.uploadedFileKey,
          uploadedStreamUrl: retrieved.uploadedStreamUrl,
          thumbnailUrl: retrieved.thumbnailUrl,
        };
      } else {
        failJob(job, 'Provide a video URL or upload a video file first.');
        return;
      }

      const project = await executeSourceClippingPipeline(analyzePayload, (stage, detail) => {
        advanceStage(job, stage, detail);
      });

      job.project = project;
      advanceStage(job, 'ready_for_download', `${project.clips.length} playable clip(s) ready.`);
    } catch (err) {
      failJob(job, extractFriendlyErrorMessage(err));
    }
  })();

  return structuredClone(job);
}

export function getIngestionJob(jobId: string): IngestionJobState | undefined {
  const j = jobs.get(jobId);
  return j ? structuredClone(j) : undefined;
}

export function subscribeToJob(
  jobId: string,
  listener: (state: IngestionJobState) => void
): () => void {
  jobEmitter.on(jobId, listener);
  return () => {
    jobEmitter.off(jobId, listener);
  };
}
