export type SocialPlatform =
  | 'TikTok'
  | 'Instagram Reels'
  | 'YouTube Shorts'
  | 'Facebook Reels'
  | 'LinkedIn'
  | 'X';

export type SourcePlatform =
  | 'YouTube'
  | 'TikTok'
  | 'Twitch'
  | 'Facebook'
  | 'Instagram'
  | 'X'
  | 'Vimeo'
  | 'Webpage'
  | 'Direct Upload'
  | 'Direct Video URL';

export type MomentType =
  | 'Surprising Information'
  | 'Strong Opinion'
  | 'Personal Story'
  | 'Useful Tutorial'
  | 'Funny Moment'
  | 'Emotional Moment'
  | 'Interesting Demonstration'
  | 'Controversial Discussion';

export interface SubtitleSegment {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  highlightWords: string[];
  speaker?: string;
}

export interface HookVariation {
  style: 'Curiosity' | 'Surprise' | 'Question';
  text: string;
  score: number;
}

export interface ScoreBreakdown {
  hookStrength: number;
  retentionPotential: number;
  storyCompleteness: number;
  emotionalImpact: number;
  shareability: number;
  audienceRelevance: number;
  contentValue: number;
  visualAudioQuality: number;
}

export interface QualityCheckItem {
  label: string;
  passed: boolean;
  note: string;
}

export interface SubtitleStyleConfig {
  preset: 'bold-impact' | 'karaoke-amber' | 'clean-studio' | 'high-contrast-box';
  fontSize: 'md' | 'lg' | 'xl';
  position: 'bottom' | 'center' | 'top';
  uppercase: boolean;
  highlightColor: string;
}

export interface ClipEditsConfig {
  silenceRemoval: boolean;
  fillerWordRemoval: boolean;
  dynamicZoom: boolean;
  speakerTracking: boolean;
  aspectRatio: '9:16' | '1:1' | '16:9';
  bRollSuggestion: string;
  musicMood: string;
  hookRepositioned: boolean;
  loopEnding: boolean;
}

export interface ClipPerformance {
  views: number;
  avgWatchTimeSec: number;
  completionRate: number;
  shares: number;
  saves: number;
  publishedPlatform: SocialPlatform;
}

export interface GeneratedClip {
  id: string;
  projectId: string;
  rank: number;
  title: string;
  momentType: MomentType;
  startTime: string;
  endTime: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  overallScore: number;
  scoreBreakdown: ScoreBreakdown;
  storyStructure: {
    hook: string;
    context: string;
    mainContent: string;
    payoff: string;
  };
  activeHookIndex: number;
  hookVariations: HookVariation[];
  targetPlatform: SocialPlatform;
  caption: string;
  description: string;
  hashtags: string[];
  thumbnailText: string;
  callToAction: string;
  sharingTrigger: string;
  subtitles: SubtitleSegment[];
  subtitleStyle: SubtitleStyleConfig;
  edits: ClipEditsConfig;
  qualityControl: QualityCheckItem[];
  thumbnailUrl: string;
  sourceId: string;
  clipFileKey: string;
  clipVideoUrl: string;
  hasAudio: boolean;
  verifiedSourceIntegrity: boolean;
  includeCaptions?: boolean;
  sourceVideoUrl?: string;
  uploadedFileKey?: string;
  performance?: ClipPerformance;
}

export interface VideoProject {
  id: string;
  sourceId: string;
  title: string;
  sourceUrl: string;
  sourcePlatform: SourcePlatform;
  durationSec: number;
  durationLabel: string;
  thumbnailUrl: string;
  uploadedFileKey?: string;
  uploadedStreamUrl?: string;
  hasAudio: boolean;
  topics: string[];
  speakers: string[];
  summary: string;
  createdAt: string;
  status: 'ready' | 'analyzing' | 'error';
  clips: GeneratedClip[];
  targetClipCount: number;
  durationRange: { minSec: number; maxSec: number };
}

export type UrlClassification =
  | 'direct_video_url'
  | 'social_media_url'
  | 'webpage_url'
  | 'invalid_url'
  | 'unsupported_url';

export type IngestionStageKey =
  | 'validating_link'
  | 'identifying_platform'
  | 'accessing_video'
  | 'retrieving_source_video'
  | 'verifying_video'
  | 'preparing_video'
  | 'analyzing_content'
  | 'generating_clips'
  | 'rendering_clips'
  | 'validating_playback'
  | 'ready_for_download'
  | 'error';

export interface IngestionStageStatus {
  key: IngestionStageKey;
  label: string;
  detail: string;
  status: 'pending' | 'active' | 'done' | 'error';
  updatedAt?: string;
}

export interface IngestionJobState {
  jobId: string;
  url: string;
  classification?: UrlClassification;
  platform?: SourcePlatform;
  retrievalMethod?: string;
  currentStage: IngestionStageKey;
  stages: IngestionStageStatus[];
  error?: string;
  errorCode?: string;
  requiresAuth?: boolean;
  missingCredentials?: string[];
  project?: VideoProject;
  sourceMeta?: {
    sourceId: string;
    uploadedFileKey: string;
    uploadedStreamUrl: string;
    thumbnailUrl?: string;
    durationSec: number;
    hasAudio: boolean;
    title: string;
    author?: string;
  };
}

export interface OpenedLinkResult {
  url: string;
  classification: UrlClassification;
  platform: SourcePlatform;
  title: string;
  author: string;
  description: string;
  suggestedDurationSec: number;
  retrievalMethod?: string;
  sourceId?: string;
  thumbnailUrl?: string;
  uploadedFileKey?: string;
  uploadedStreamUrl?: string;
  hasAudio?: boolean;
  hasPlayableStream: boolean;
  requiresAuth?: boolean;
  missingCredentials?: string[];
  errorCode?: string;
  extractionError?: string;
}

export interface BrandKitConfig {
  brandName: string;
  primaryColor: string;
  accentColor: string;
  defaultSubtitlePreset: SubtitleStyleConfig['preset'];
  watermarkText: string;
  showWatermark: boolean;
  defaultPlatform: SocialPlatform;
}

export interface AnalyzeRequestPayload {
  sourceId?: string;
  title: string;
  sourceUrl: string;
  sourcePlatform: SourcePlatform;
  durationSec: number;
  targetClipCount: number;
  minDurationSec: number;
  maxDurationSec: number;
  targetPlatform: SocialPlatform;
  audienceNiche: string;
  customInstructions: string;
  transcriptOrNotes: string;
  uploadedFileKey?: string;
  uploadedStreamUrl?: string;
  thumbnailUrl?: string;
}

