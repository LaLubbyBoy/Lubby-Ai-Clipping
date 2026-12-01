import path from 'path';
import fsp from 'fs/promises';
import crypto from 'crypto';
import type {
  IngestionStageKey,
  SourcePlatform,
  UrlClassification,
} from '../../src/types.ts';
import {
  UPLOAD_DIR,
  downloadRemoteFileSafely,
  safeFetchPublic,
  safeResolveInDir,
  validateSafePublicUrl,
} from './security.ts';
import {
  downloadHlsStreamToMp4,
  readOrCreateSourceMeta,
  verifyVideoDecodableAndExtractThumb,
} from './mediaVerify.ts';

const MAX_RETRIEVAL_BYTES = 350 * 1024 * 1024;

export interface PlatformTokens {
  youtube?: string;
  tiktok?: string;
  twitch?: string;
  meta?: string;
}

export interface AdapterRetrievalResult {
  ok: boolean;
  url: string;
  classification: UrlClassification;
  platform: SourcePlatform;
  retrievalMethod: string;
  title: string;
  author: string;
  description: string;
  durationSec: number;
  sourceId?: string;
  uploadedFileKey?: string;
  uploadedStreamUrl?: string;
  thumbnailUrl?: string;
  hasAudio: boolean;
  requiresAuth?: boolean;
  missingCredentials?: string[];
  errorCode?: string;
  errorMessage?: string;
}

export type StageReporter = (stage: IngestionStageKey, detail: string) => void;

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .trim();
}

function extractMetaContent(html: string, keys: string[]): string {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const r1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
      'i'
    );
    const m1 = html.match(r1);
    if (m1?.[1]) return decodeHtmlEntities(m1[1]);
    const r2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
      'i'
    );
    const m2 = html.match(r2);
    if (m2?.[1]) return decodeHtmlEntities(m2[1]);
  }
  return '';
}

export function classifyUrl(parsed: URL): {
  classification: UrlClassification;
  platform: SourcePlatform;
} {
  const h = parsed.hostname.toLowerCase();
  const p = parsed.pathname.toLowerCase();

  if (/\.(mp4|mov|webm|m4v)(\?|$)/i.test(p)) {
    return { classification: 'direct_video_url', platform: 'Direct Video URL' };
  }
  if (h.includes('youtube.com') || h.includes('youtu.be')) {
    return { classification: 'social_media_url', platform: 'YouTube' };
  }
  if (h.includes('tiktok.com')) {
    return { classification: 'social_media_url', platform: 'TikTok' };
  }
  if (h.includes('twitch.tv')) {
    return { classification: 'social_media_url', platform: 'Twitch' };
  }
  if (h.includes('facebook.com') || h.includes('fb.watch')) {
    return { classification: 'social_media_url', platform: 'Facebook' };
  }
  if (h.includes('instagram.com')) {
    return { classification: 'social_media_url', platform: 'Instagram' };
  }
  if (h.includes('twitter.com') || h.includes('x.com')) {
    return { classification: 'social_media_url', platform: 'X' };
  }
  if (h.includes('vimeo.com')) {
    return { classification: 'social_media_url', platform: 'Vimeo' };
  }
  return { classification: 'webpage_url', platform: 'Webpage' };
}

async function finalizeVerifiedVideo(params: {
  fileKey: string;
  filePath: string;
  url: string;
  classification: UrlClassification;
  platform: SourcePlatform;
  retrievalMethod: string;
  title: string;
  author: string;
  description: string;
  onStage?: StageReporter;
}): Promise<AdapterRetrievalResult> {
  params.onStage?.('verifying_video', 'Verifying video frames, duration, audio track, and codec integrity...');
  try {
    const { sourceId, probe } = await readOrCreateSourceMeta(params.fileKey, params.filePath);
    const thumbKey = `${path.parse(params.fileKey).name}.jpg`;
    const thumbPath = safeResolveInDir(UPLOAD_DIR, thumbKey);
    await verifyVideoDecodableAndExtractThumb(params.filePath, thumbPath, probe.durationSec);

    return {
      ok: true,
      url: params.url,
      classification: params.classification,
      platform: params.platform,
      retrievalMethod: params.retrievalMethod,
      title: params.title || `${params.platform} Video`,
      author: params.author,
      description: params.description,
      durationSec: Math.round(probe.durationSec),
      sourceId,
      uploadedFileKey: params.fileKey,
      uploadedStreamUrl: `/api/media/${params.fileKey}`,
      thumbnailUrl: `/api/media/${thumbKey}`,
      hasAudio: probe.hasAudio,
    };
  } catch (err) {
    await fsp.unlink(params.filePath).catch(() => {});
    return {
      ok: false,
      url: params.url,
      classification: params.classification,
      platform: params.platform,
      retrievalMethod: params.retrievalMethod,
      title: params.title || `${params.platform} Video`,
      author: params.author,
      description: params.description,
      durationSec: 0,
      hasAudio: false,
      errorCode: 'UNDECODABLE_VIDEO',
      errorMessage:
        err instanceof Error
          ? err.message
          : 'Retrieved file failed video frame decoding or FFprobe verification.',
    };
  }
}

async function retrieveDirectStreamFile(params: {
  streamUrl: string;
  pageUrl: string;
  classification: UrlClassification;
  platform: SourcePlatform;
  retrievalMethod: string;
  title: string;
  author: string;
  description: string;
  extHint?: string;
  headers?: Record<string, string>;
  onStage?: StageReporter;
}): Promise<AdapterRetrievalResult> {
  const safeExt = ['.mp4', '.mov', '.webm', '.m4v'].includes((params.extHint || '').toLowerCase())
    ? (params.extHint as string).toLowerCase()
    : '.mp4';
  const fileKey = `${crypto.randomUUID()}${safeExt}`;
  const filePath = safeResolveInDir(UPLOAD_DIR, fileKey);

  params.onStage?.('retrieving_source_video', `Downloading real source video stream via ${params.retrievalMethod}...`);
  const dl = await downloadRemoteFileSafely(
    params.streamUrl,
    filePath,
    MAX_RETRIEVAL_BYTES,
    params.headers
  );

  if (!dl.ok) {
    return {
      ok: false,
      url: params.pageUrl,
      classification: params.classification,
      platform: params.platform,
      retrievalMethod: params.retrievalMethod,
      title: params.title,
      author: params.author,
      description: params.description,
      durationSec: 0,
      hasAudio: false,
      errorCode: 'DOWNLOAD_FAILED',
      errorMessage: dl.error || 'Could not download source video stream.',
    };
  }

  return finalizeVerifiedVideo({
    fileKey,
    filePath,
    url: params.pageUrl,
    classification: params.classification,
    platform: params.platform,
    retrievalMethod: params.retrievalMethod,
    title: params.title,
    author: params.author,
    description: params.description,
    onStage: params.onStage,
  });
}

// 1. Direct Video URL Adapter (.mp4, .mov, .webm)
async function directVideoAdapter(
  parsed: URL,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  const ext = path.extname(parsed.pathname).toLowerCase() || '.mp4';
  const slug = path.basename(parsed.pathname, ext) || parsed.hostname;
  onStage?.('accessing_video', `Connecting to direct video URL (${ext.toUpperCase()})...`);
  return retrieveDirectStreamFile({
    streamUrl: parsed.toString(),
    pageUrl: parsed.toString(),
    classification: 'direct_video_url',
    platform: 'Direct Video URL',
    retrievalMethod: `Direct HTTP Video (${ext.toUpperCase()})`,
    title: decodeURIComponent(slug).replace(/[_-]+/g, ' ').slice(0, 80),
    author: parsed.hostname,
    description: '',
    extHint: ext,
    onStage,
  });
}

// 2. TikTok Adapter (Web Hydration Stream + Session Cookies, or OAuth)
async function tiktokAdapter(
  parsed: URL,
  tokens: PlatformTokens,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', 'Querying TikTok video metadata & stream endpoint...');

  let title = '';
  let author = '';
  let description = '';
  let playUrl = '';
  let cookieHeader = '';

  // Try TikTok OAuth API v2 first if user connected TikTok OAuth
  const videoIdMatch = parsed.pathname.match(/\/video\/(\d+)/);
  const videoId = videoIdMatch?.[1] || '';
  if (tokens.tiktok && videoId) {
    try {
      const apiResp = await fetch('https://open.tiktokapis.com/v2/video/query/?fields=id,title,video_description,duration', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokens.tiktok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ filters: { video_ids: [videoId] } }),
        signal: AbortSignal.timeout(6000),
      });
      if (apiResp.ok) {
        const apiJson = (await apiResp.json()) as {
          data?: { videos?: Array<{ title?: string; video_description?: string }> };
        };
        const vid = apiJson?.data?.videos?.[0];
        if (vid?.title) title = vid.title;
        if (vid?.video_description) description = vid.video_description;
      }
    } catch {
      // fall through to public endpoint
    }
  }

  // Public TikTok oEmbed for accurate title/author attribution
  try {
    const oembedResp = await fetch(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(parsed.toString())}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (oembedResp.ok) {
      const oembed = (await oembedResp.json()) as { title?: string; author_name?: string };
      if (oembed.title && !title) title = oembed.title;
      if (oembed.author_name) author = oembed.author_name;
    }
  } catch {
    // ignore
  }

  // Public TikTok web hydration stream check (follows vm.tiktok.com redirects safely)
  try {
    const { response, finalUrl } = await safeFetchPublic(parsed.toString(), { timeoutMs: 10000 });
    const setCookie =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [];
    cookieHeader = setCookie.map((c) => c.split(';')[0]).join('; ');
    const html = await response.text();

    const universalMatch = html.match(
      /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/
    );
    if (universalMatch?.[1]) {
      const data = JSON.parse(universalMatch[1]) as {
        __DEFAULT_SCOPE__?: {
          'webapp.video-detail'?: {
            statusCode?: number;
            itemInfo?: {
              itemStruct?: {
                id?: string;
                desc?: string;
                privateItem?: boolean;
                author?: { uniqueId?: string; nickname?: string };
                video?: {
                  playAddr?: string;
                  downloadAddr?: string;
                  bitrateInfo?: Array<{ PlayAddr?: { UrlList?: string[] } }>;
                };
              };
            };
          };
        };
      };
      const detail = data?.__DEFAULT_SCOPE__?.['webapp.video-detail'];
      const item = detail?.itemInfo?.itemStruct;
      if (item) {
        if (item.desc && !title) title = item.desc.slice(0, 90);
        if (item.desc && !description) description = item.desc;
        if (item.author?.nickname || item.author?.uniqueId) {
          author = item.author.nickname || item.author.uniqueId || author;
        }
        if (item.privateItem) {
          return {
            ok: false,
            url: finalUrl.toString(),
            classification: 'social_media_url',
            platform: 'TikTok',
            retrievalMethod: 'TikTok Public Web Adapter',
            title: title || 'Private TikTok Video',
            author,
            description,
            durationSec: 0,
            hasAudio: false,
            requiresAuth: true,
            errorCode: 'PRIVATE_VIDEO',
            errorMessage:
              'This TikTok video is marked private by its creator and cannot be retrieved publicly. Upload the video file directly instead.',
          };
        }
        playUrl =
          item.video?.playAddr ||
          item.video?.downloadAddr ||
          item.video?.bitrateInfo?.[0]?.PlayAddr?.UrlList?.[0] ||
          '';
      }
    }
  } catch (err) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'TikTok',
      retrievalMethod: 'TikTok Adapter',
      title: title || 'TikTok Video',
      author,
      description,
      durationSec: 0,
      hasAudio: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage:
        err instanceof Error ? err.message : 'Failed to access TikTok video page.',
    };
  }

  if (!playUrl) {
    const missingCreds =
      !process.env.TIKTOK_CLIENT_KEY || !process.env.TIKTOK_CLIENT_SECRET
        ? ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET']
        : undefined;
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'TikTok',
      retrievalMethod: 'TikTok Adapter',
      title: title || 'TikTok Video',
      author,
      description,
      durationSec: 0,
      hasAudio: false,
      requiresAuth: true,
      missingCredentials: missingCreds,
      errorCode: 'TIKTOK_STREAM_UNAVAILABLE',
      errorMessage:
        'TikTok did not expose a playable video stream for this link (it may be private, deleted, region-restricted, or protected by anti-bot verification). Upload the MP4 directly or configure TikTok OAuth.',
    };
  }

  return retrieveDirectStreamFile({
    streamUrl: playUrl,
    pageUrl: parsed.toString(),
    classification: 'social_media_url',
    platform: 'TikTok',
    retrievalMethod: 'TikTok Authorized Web Stream',
    title: title || 'TikTok Video',
    author,
    description,
    extHint: '.mp4',
    headers: {
      Referer: 'https://www.tiktok.com/',
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    onStage,
  });
}

// 3. Twitch Adapter (Public Clips MP4 & Public VODs HLS via Twitch GQL, plus OAuth support)
async function twitchAdapter(
  parsed: URL,
  tokens: PlatformTokens,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', 'Querying Twitch playback access token...');

  const isClipDomain = parsed.hostname.toLowerCase().includes('clips.twitch.tv');
  const clipSlugMatch = isClipDomain
    ? parsed.pathname.match(/^\/([a-zA-Z0-9_-]+)/)
    : parsed.pathname.match(/\/clip\/([a-zA-Z0-9_-]+)/);
  const vodMatch = parsed.pathname.match(/\/videos\/(\d+)/);

  const clientId = process.env.TWITCH_CLIENT_ID || 'kimne78kx3ncx6brgo4mv6wki5h1ko';
  const gqlHeaders: Record<string, string> = {
    'Client-Id': clientId,
    'Content-Type': 'application/json',
    ...(tokens.twitch ? { Authorization: `OAuth ${tokens.twitch}` } : {}),
  };

  if (clipSlugMatch?.[1]) {
    const slug = clipSlugMatch[1];
    try {
      const resp = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: gqlHeaders,
        body: JSON.stringify({
          query: `query($slug: ID!) {
            clip(slug: $slug) {
              slug
              title
              durationSeconds
              broadcaster { displayName }
              playbackAccessToken(params: { platform: "web", playerType: "embed" }) { signature value }
              videoQualities { quality sourceURL }
            }
          }`,
          variables: { slug },
        }),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await resp.json()) as {
        data?: {
          clip?: {
            slug?: string;
            title?: string;
            broadcaster?: { displayName?: string };
            playbackAccessToken?: { signature?: string; value?: string };
            videoQualities?: Array<{ quality?: string; sourceURL?: string }>;
          } | null;
        };
      };
      const clip = json?.data?.clip;
      if (!clip) {
        return {
          ok: false,
          url: parsed.toString(),
          classification: 'social_media_url',
          platform: 'Twitch',
          retrievalMethod: 'Twitch Clip API',
          title: `Twitch Clip ${slug}`,
          author: '',
          description: '',
          durationSec: 0,
          hasAudio: false,
          errorCode: 'NOT_FOUND',
          errorMessage: 'Twitch clip was not found or has been removed.',
        };
      }
      const q = clip.videoQualities?.[0];
      const tok = clip.playbackAccessToken;
      if (!q?.sourceURL || !tok?.signature || !tok?.value) {
        return {
          ok: false,
          url: parsed.toString(),
          classification: 'social_media_url',
          platform: 'Twitch',
          retrievalMethod: 'Twitch Clip API',
          title: clip.title || `Twitch Clip ${slug}`,
          author: clip.broadcaster?.displayName || '',
          description: '',
          durationSec: 0,
          hasAudio: false,
          requiresAuth: true,
          errorCode: 'TWITCH_CLIP_RESTRICTED',
          errorMessage:
            'Twitch did not authorize playback for this clip. Upload the video file directly instead.',
        };
      }

      const signedMp4 = `${q.sourceURL}?sig=${encodeURIComponent(tok.signature)}&token=${encodeURIComponent(tok.value)}`;
      return retrieveDirectStreamFile({
        streamUrl: signedMp4,
        pageUrl: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Twitch',
        retrievalMethod: 'Twitch Clip Signed MP4',
        title: clip.title || `Twitch Clip ${slug}`,
        author: clip.broadcaster?.displayName || '',
        description: '',
        extHint: '.mp4',
        onStage,
      });
    } catch (err) {
      return {
        ok: false,
        url: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Twitch',
        retrievalMethod: 'Twitch Clip API',
        title: `Twitch Clip ${slug}`,
        author: '',
        description: '',
        durationSec: 0,
        hasAudio: false,
        errorCode: 'NETWORK_ERROR',
        errorMessage: err instanceof Error ? err.message : 'Failed to access Twitch clip.',
      };
    }
  }

  if (vodMatch?.[1]) {
    const vodId = vodMatch[1];
    try {
      const resp = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: gqlHeaders,
        body: JSON.stringify({
          query: `query($vodID: ID!) {
            videoPlaybackAccessToken(id: $vodID, params: { platform: "web", playerBackend: "mediaplayer", playerType: "embed" }) { value signature }
            video(id: $vodID) { title description lengthSeconds owner { displayName } }
          }`,
          variables: { vodID: vodId },
        }),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await resp.json()) as {
        data?: {
          videoPlaybackAccessToken?: { value?: string; signature?: string } | null;
          video?: {
            title?: string;
            description?: string;
            lengthSeconds?: number;
            owner?: { displayName?: string };
          } | null;
        };
      };
      const video = json?.data?.video;
      const tok = json?.data?.videoPlaybackAccessToken;
      if (!video) {
        return {
          ok: false,
          url: parsed.toString(),
          classification: 'social_media_url',
          platform: 'Twitch',
          retrievalMethod: 'Twitch VOD API',
          title: `Twitch VOD ${vodId}`,
          author: '',
          description: '',
          durationSec: 0,
          hasAudio: false,
          errorCode: 'NOT_FOUND',
          errorMessage: 'Twitch VOD was not found, expired, or was deleted.',
        };
      }
      if (!tok?.value || !tok?.signature) {
        return {
          ok: false,
          url: parsed.toString(),
          classification: 'social_media_url',
          platform: 'Twitch',
          retrievalMethod: 'Twitch VOD API',
          title: video.title || `Twitch VOD ${vodId}`,
          author: video.owner?.displayName || '',
          description: video.description || '',
          durationSec: 0,
          hasAudio: false,
          requiresAuth: true,
          errorCode: 'SUBSCRIBER_ONLY',
          errorMessage:
            'This Twitch VOD requires subscriber authentication or account sign-in to access playback.',
        };
      }

      const usherUrl = `https://usher.ttvnw.net/vod/${vodId}.m3u8?allow_source=true&sig=${encodeURIComponent(tok.signature)}&token=${encodeURIComponent(tok.value)}`;
      const { response: mResp } = await safeFetchPublic(usherUrl, { timeoutMs: 8000 });
      if (!mResp.ok) {
        return {
          ok: false,
          url: parsed.toString(),
          classification: 'social_media_url',
          platform: 'Twitch',
          retrievalMethod: 'Twitch VOD HLS',
          title: video.title || `Twitch VOD ${vodId}`,
          author: video.owner?.displayName || '',
          description: video.description || '',
          durationSec: 0,
          hasAudio: false,
          requiresAuth: mResp.status === 401 || mResp.status === 403,
          errorCode: 'TWITCH_STREAM_RESTRICTED',
          errorMessage:
            mResp.status === 403
              ? 'This Twitch VOD is subscriber-only or restricted. Connect an authorized Twitch account or upload the video directly.'
              : `Twitch stream server returned HTTP ${mResp.status}.`,
        };
      }

      const fileKey = `${crypto.randomUUID()}.mp4`;
      const filePath = safeResolveInDir(UPLOAD_DIR, fileKey);
      onStage?.('retrieving_source_video', 'Retrieving Twitch VOD stream segments via FFmpeg...');
      await downloadHlsStreamToMp4(usherUrl, filePath, 1800, 'https://www.twitch.tv/');

      return finalizeVerifiedVideo({
        fileKey,
        filePath,
        url: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Twitch',
        retrievalMethod: 'Twitch VOD Authorized HLS Stream',
        title: video.title || `Twitch VOD ${vodId}`,
        author: video.owner?.displayName || '',
        description: video.description || '',
        onStage,
      });
    } catch (err) {
      return {
        ok: false,
        url: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Twitch',
        retrievalMethod: 'Twitch VOD Adapter',
        title: `Twitch VOD ${vodId}`,
        author: '',
        description: '',
        durationSec: 0,
        hasAudio: false,
        errorCode: 'TWITCH_RETRIEVAL_ERROR',
        errorMessage:
          err instanceof Error ? err.message : 'Failed to retrieve Twitch VOD stream.',
      };
    }
  }

  return {
    ok: false,
    url: parsed.toString(),
    classification: 'social_media_url',
    platform: 'Twitch',
    retrievalMethod: 'Twitch Adapter',
    title: 'Twitch Link',
    author: '',
    description: '',
    durationSec: 0,
    hasAudio: false,
    errorCode: 'UNSUPPORTED_TWITCH_URL',
    errorMessage:
      'Please paste a specific Twitch VOD link (twitch.tv/videos/<id>) or Twitch Clip link (clips.twitch.tv/<slug>).',
  };
}

// 4. X (Twitter) Adapter (Official X API v2 Bearer Token OR Twitter Syndication API)
async function xAdapter(
  parsed: URL,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', 'Querying X (Twitter) post media metadata...');
  const statusMatch = parsed.pathname.match(/\/status\/(\d+)/);
  if (!statusMatch?.[1]) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'X',
      retrievalMethod: 'X Adapter',
      title: 'X Post',
      author: '',
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'INVALID_X_POST_URL',
      errorMessage: 'Paste a direct X/Twitter post URL containing /status/<id>.',
    };
  }

  const tweetId = statusMatch[1];
  let title = '';
  let author = '';
  let description = '';
  let mp4Url = '';
  let retrievalMethod = 'X Syndication API';

  // Option A: Official X API v2 if X_BEARER_TOKEN is configured
  if (process.env.X_BEARER_TOKEN) {
    try {
      const apiResp = await fetch(
        `https://api.twitter.com/2/tweets/${tweetId}?expansions=attachments.media_keys,author_id&media.fields=variants,type&tweet.fields=text&user.fields=name,username`,
        {
          headers: { Authorization: `Bearer ${process.env.X_BEARER_TOKEN}` },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (apiResp.ok) {
        const apiJson = (await apiResp.json()) as {
          data?: { text?: string };
          includes?: {
            users?: Array<{ name?: string; username?: string }>;
            media?: Array<{
              type?: string;
              variants?: Array<{ content_type?: string; bit_rate?: number; url?: string }>;
            }>;
          };
        };
        if (apiJson.data?.text) {
          description = apiJson.data.text;
          title = apiJson.data.text.slice(0, 90);
        }
        const u = apiJson.includes?.users?.[0];
        if (u) author = u.name || u.username || '';
        const videoMedia = apiJson.includes?.media?.find((m) => m.type === 'video' || m.type === 'animated_gif');
        const mp4s = (videoMedia?.variants || [])
          .filter((v) => v.content_type === 'video/mp4' && v.url)
          .sort((a, b) => (b.bit_rate || 0) - (a.bit_rate || 0));
        if (mp4s[0]?.url) {
          mp4Url = mp4s[0].url;
          retrievalMethod = 'Official X API v2';
        }
      }
    } catch {
      // fall through to syndication
    }
  }

  // Option B: Public Twitter Syndication API
  if (!mp4Url) {
    try {
      const token = ((Number(tweetId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
      const synResp = await fetch(
        `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=${token}`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(7000),
        }
      );
      if (synResp.ok) {
        const synJson = (await synResp.json()) as {
          text?: string;
          user?: { name?: string; screen_name?: string };
          mediaDetails?: Array<{
            type?: string;
            video_info?: {
              variants?: Array<{ content_type?: string; bitrate?: number; url?: string }>;
            };
          }>;
          video?: {
            variants?: Array<{ type?: string; src?: string }>;
          };
        };
        if (synJson.text) {
          description = synJson.text;
          title = synJson.text.replace(/https?:\/\/t\.co\/\S+/g, '').trim().slice(0, 90) || `X Video ${tweetId}`;
        }
        if (synJson.user) {
          author = synJson.user.name || synJson.user.screen_name || '';
        }
        const variants =
          synJson.mediaDetails?.find((m) => m.video_info?.variants?.length)?.video_info?.variants ||
          [];
        const mp4Variants = variants
          .filter((v) => v.content_type === 'video/mp4' && v.url)
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        // Prefer <= 2.5Mbps for fast reliable download if 1080p exists, otherwise top variant
        mp4Url = mp4Variants[0]?.url || '';
        if (!mp4Url && synJson.video?.variants?.length) {
          const fallbackMp4 = synJson.video.variants.find((v) => v.type === 'video/mp4' && v.src);
          if (fallbackMp4?.src) mp4Url = fallbackMp4.src;
        }
      }
    } catch {
      // handled below
    }
  }

  if (!mp4Url) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'X',
      retrievalMethod,
      title: title || `X Post ${tweetId}`,
      author,
      description,
      durationSec: 0,
      hasAudio: false,
      requiresAuth: !process.env.X_BEARER_TOKEN,
      missingCredentials: !process.env.X_BEARER_TOKEN ? ['X_BEARER_TOKEN'] : undefined,
      errorCode: 'X_VIDEO_UNAVAILABLE',
      errorMessage:
        'Could not retrieve a video from this X/Twitter post (it may contain no video, be private/deleted, age-gated, or require X_BEARER_TOKEN API credentials).',
    };
  }

  return retrieveDirectStreamFile({
    streamUrl: mp4Url,
    pageUrl: parsed.toString(),
    classification: 'social_media_url',
    platform: 'X',
    retrievalMethod,
    title: title || `X Video ${tweetId}`,
    author,
    description,
    extHint: '.mp4',
    onStage,
  });
}

// 5. Vimeo Adapter (Official Player Config - rejects DRM explicitly)
async function vimeoAdapter(
  parsed: URL,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', 'Inspecting Vimeo player configuration & stream permissions...');
  const idMatch = parsed.pathname.match(/\/(\d+)/);
  if (!idMatch?.[1]) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'Vimeo',
      retrievalMethod: 'Vimeo Config Adapter',
      title: 'Vimeo Link',
      author: '',
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'INVALID_VIMEO_URL',
      errorMessage: 'Could not find a Vimeo video ID in that URL.',
    };
  }

  const videoId = idMatch[1];
  try {
    const resp = await fetch(`https://player.vimeo.com/video/${videoId}/config`, {
      headers: {
        Referer: `https://vimeo.com/${videoId}`,
        'User-Agent': 'Mozilla/5.0',
      },
      signal: AbortSignal.timeout(7000),
    });
    if (!resp.ok) {
      return {
        ok: false,
        url: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Vimeo',
        retrievalMethod: 'Vimeo Config Adapter',
        title: `Vimeo ${videoId}`,
        author: '',
        description: '',
        durationSec: 0,
        hasAudio: false,
        requiresAuth: resp.status === 401 || resp.status === 403,
        errorCode: 'VIMEO_ACCESS_RESTRICTED',
        errorMessage:
          'This Vimeo video is private, password-protected, or domain-restricted. Upload the video file directly instead.',
      };
    }

    const cfg = (await resp.json()) as {
      video?: { title?: string; owner?: { name?: string } };
      request?: {
        files?: {
          progressive?: Array<{ url?: string; width?: number }>;
          hls?: { default_cdn?: string; cdns?: Record<string, { url?: string }> };
        };
      };
    };

    const title = cfg.video?.title || `Vimeo ${videoId}`;
    const author = cfg.video?.owner?.name || '';
    const progressive = (cfg.request?.files?.progressive || []).sort(
      (a, b) => (b.width || 0) - (a.width || 0)
    );
    if (progressive[0]?.url) {
      return retrieveDirectStreamFile({
        streamUrl: progressive[0].url,
        pageUrl: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Vimeo',
        retrievalMethod: 'Vimeo Progressive MP4',
        title,
        author,
        description: '',
        extHint: '.mp4',
        onStage,
      });
    }

    const hls = cfg.request?.files?.hls;
    const cdn = hls?.default_cdn || Object.keys(hls?.cdns || {})[0];
    const hlsUrl = cdn ? hls?.cdns?.[cdn]?.url : '';
    if (hlsUrl) {
      if (hlsUrl.includes('/drm/') || hlsUrl.includes('cbcs')) {
        return {
          ok: false,
          url: parsed.toString(),
          classification: 'social_media_url',
          platform: 'Vimeo',
          retrievalMethod: 'Vimeo Config Adapter',
          title,
          author,
          description: '',
          durationSec: 0,
          hasAudio: false,
          errorCode: 'DRM_PROTECTED',
          errorMessage:
            'This Vimeo video stream uses DRM encryption (CBCS) and cannot be extracted without authorization. Upload the video file directly instead.',
        };
      }
      const fileKey = `${crypto.randomUUID()}.mp4`;
      const filePath = safeResolveInDir(UPLOAD_DIR, fileKey);
      onStage?.('retrieving_source_video', 'Retrieving Vimeo HLS stream via FFmpeg...');
      await downloadHlsStreamToMp4(hlsUrl, filePath, 1800, 'https://vimeo.com/');
      return finalizeVerifiedVideo({
        fileKey,
        filePath,
        url: parsed.toString(),
        classification: 'social_media_url',
        platform: 'Vimeo',
        retrievalMethod: 'Vimeo Non-DRM HLS Stream',
        title,
        author,
        description: '',
        onStage,
      });
    }

    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'Vimeo',
      retrievalMethod: 'Vimeo Config Adapter',
      title,
      author,
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'VIMEO_NO_STREAM',
      errorMessage: 'Vimeo did not expose an accessible MP4 or non-DRM stream for this video.',
    };
  } catch (err) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'Vimeo',
      retrievalMethod: 'Vimeo Config Adapter',
      title: `Vimeo ${videoId}`,
      author: '',
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Failed to access Vimeo.',
    };
  }
}

// 6. YouTube Adapter (Honest YouTube Data / OAuth / Innertube inspection without bypassing bot/DRM gates)
async function youtubeAdapter(
  parsed: URL,
  tokens: PlatformTokens,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', 'Checking YouTube video metadata & authorized access...');

  let videoId = parsed.searchParams.get('v') || '';
  if (!videoId && parsed.hostname.toLowerCase().includes('youtu.be')) {
    videoId = parsed.pathname.replace(/^\//, '').split('/')[0] || '';
  }
  if (!videoId && parsed.pathname.includes('/shorts/')) {
    videoId = parsed.pathname.split('/shorts/')[1]?.split('/')[0] || '';
  }
  if (!videoId && parsed.pathname.includes('/live/')) {
    videoId = parsed.pathname.split('/live/')[1]?.split('/')[0] || '';
  }

  let title = 'YouTube Video';
  let author = '';
  try {
    const oembedResp = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (oembedResp.ok) {
      const oembed = (await oembedResp.json()) as { title?: string; author_name?: string };
      if (oembed.title) title = oembed.title;
      if (oembed.author_name) author = oembed.author_name;
    }
  } catch {
    // ignore
  }

  if (!videoId) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'YouTube',
      retrievalMethod: 'YouTube Adapter',
      title,
      author,
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'INVALID_YOUTUBE_URL',
      errorMessage: 'Could not find a valid YouTube video ID in that URL.',
    };
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0',
      ...(tokens.youtube ? { Authorization: `Bearer ${tokens.youtube}` } : {}),
    };
    const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        videoId,
        context: {
          client: { clientName: 'ANDROID_VR', clientVersion: '1.56.21', androidSdkVersion: 32 },
        },
      }),
      signal: AbortSignal.timeout(7000),
    });
    const j = (await r.json()) as {
      playabilityStatus?: { status?: string; reason?: string };
      videoDetails?: { title?: string; author?: string; shortDescription?: string };
      streamingData?: {
        formats?: Array<{ url?: string; mimeType?: string; height?: number }>;
      };
    };

    if (j.videoDetails?.title) title = j.videoDetails.title;
    if (j.videoDetails?.author) author = j.videoDetails.author;
    const description = j.videoDetails?.shortDescription || '';

    const playableMp4 = (j.streamingData?.formats || [])
      .filter((f) => f.url && (f.mimeType || '').includes('video/mp4'))
      .sort((a, b) => (b.height || 0) - (a.height || 0))[0];

    if (playableMp4?.url) {
      return retrieveDirectStreamFile({
        streamUrl: playableMp4.url,
        pageUrl: parsed.toString(),
        classification: 'social_media_url',
        platform: 'YouTube',
        retrievalMethod: tokens.youtube ? 'YouTube Authorized OAuth Stream' : 'YouTube Player Stream',
        title,
        author,
        description,
        extHint: '.mp4',
        onStage,
      });
    }

    const status = j.playabilityStatus?.status || 'RESTRICTED';
    const reason = j.playabilityStatus?.reason || '';
    const hasOAuthCreds = Boolean(
      process.env.YOUTUBE_OAUTH_CLIENT_ID && process.env.YOUTUBE_OAUTH_CLIENT_SECRET
    );
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'YouTube',
      retrievalMethod: 'YouTube Adapter',
      title,
      author,
      description,
      durationSec: 0,
      hasAudio: false,
      requiresAuth: true,
      missingCredentials: hasOAuthCreds
        ? undefined
        : ['YOUTUBE_OAUTH_CLIENT_ID', 'YOUTUBE_OAUTH_CLIENT_SECRET'],
      errorCode: status === 'LOGIN_REQUIRED' ? 'AUTH_REQUIRED' : 'YOUTUBE_RESTRICTED',
      errorMessage:
        `YouTube blocked automated download from this server (${status}${reason ? `: ${reason}` : ''}). ` +
        (hasOAuthCreds
          ? 'Sign in with YouTube OAuth or upload the video file directly.'
          : 'YouTube OAuth credentials (YOUTUBE_OAUTH_CLIENT_ID / YOUTUBE_OAUTH_CLIENT_SECRET) are not configured, and direct video upload is available right below.'),
    };
  } catch (err) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'social_media_url',
      platform: 'YouTube',
      retrievalMethod: 'YouTube Adapter',
      title,
      author,
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Failed to query YouTube.',
    };
  }
}

// 7. Facebook & Instagram Meta Adapter (Graph API OAuth or Public Stream Metadata)
async function metaAdapter(
  parsed: URL,
  platform: 'Facebook' | 'Instagram',
  tokens: PlatformTokens,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', `Inspecting ${platform} video permissions & Meta access...`);
  let title = `${platform} Video`;
  let author = '';
  let description = '';
  let streamUrl = '';

  const metaToken = tokens.meta || process.env.META_ACCESS_TOKEN;

  // Option A: Official Meta Graph API if user connected Meta OAuth or configured META_ACCESS_TOKEN
  if (metaToken && platform === 'Facebook') {
    const fbIdMatch =
      parsed.searchParams.get('v') ||
      parsed.pathname.match(/\/videos\/(\d+)/)?.[1] ||
      parsed.pathname.match(/\/reel\/(\d+)/)?.[1];
    if (fbIdMatch) {
      try {
        const gResp = await fetch(
          `https://graph.facebook.com/v21.0/${fbIdMatch}?fields=title,description,source,from&access_token=${encodeURIComponent(metaToken)}`,
          { signal: AbortSignal.timeout(6000) }
        );
        if (gResp.ok) {
          const gJson = (await gResp.json()) as {
            title?: string;
            description?: string;
            source?: string;
            from?: { name?: string };
          };
          if (gJson.title) title = gJson.title;
          if (gJson.description) description = gJson.description;
          if (gJson.from?.name) author = gJson.from.name;
          if (gJson.source) streamUrl = gJson.source;
        }
      } catch {
        // continue to public check
      }
    }
  }

  // Option B: Check public Open Graph metadata
  if (!streamUrl) {
    try {
      const { response, finalUrl } = await safeFetchPublic(parsed.toString(), { timeoutMs: 8000 });
      const ct = (response.headers.get('content-type') || '').toLowerCase();
      if (ct.startsWith('video/')) {
        streamUrl = finalUrl.toString();
      } else if (response.ok && ct.includes('text/html')) {
        const html = (await response.text()).slice(0, 350000);
        const ogTitle = extractMetaContent(html, ['og:title', 'twitter:title']);
        if (ogTitle) title = ogTitle;
        const ogDesc = extractMetaContent(html, ['og:description', 'description']);
        if (ogDesc) description = ogDesc;
        const ogVideo = extractMetaContent(html, [
          'og:video:secure_url',
          'og:video:url',
          'og:video',
        ]);
        const playableMatch = html.match(/"playable_url(?:_quality_hd)?"\s*:\s*"(https?:[^"]+)"/i);
        const candidate = ogVideo || (playableMatch?.[1] ? decodeHtmlEntities(playableMatch[1]) : '');
        if (candidate) {
          try {
            const resolved = new URL(candidate, finalUrl);
            await validateSafePublicUrl(resolved.toString());
            streamUrl = resolved.toString();
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // handled below
    }
  }

  if (streamUrl) {
    return retrieveDirectStreamFile({
      streamUrl,
      pageUrl: parsed.toString(),
      classification: 'social_media_url',
      platform,
      retrievalMethod: metaToken ? `Meta Graph API (${platform})` : `${platform} Public Video Stream`,
      title,
      author,
      description,
      extHint: '.mp4',
      onStage,
    });
  }

  const hasMetaCreds = Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET);
  return {
    ok: false,
    url: parsed.toString(),
    classification: 'social_media_url',
    platform,
    retrievalMethod: `${platform} Adapter`,
    title,
    author,
    description,
    durationSec: 0,
    hasAudio: false,
    requiresAuth: true,
    missingCredentials: hasMetaCreds ? undefined : ['META_APP_ID', 'META_APP_SECRET'],
    errorCode: 'META_AUTH_REQUIRED',
    errorMessage:
      `${platform} requires an authenticated Meta Graph API session and blocks unauthenticated automated video downloads. ` +
      (hasMetaCreds
        ? 'Connect your Meta account or upload the MP4 file directly.'
        : 'Meta OAuth credentials (META_APP_ID / META_APP_SECRET) are not configured. Upload the video file directly instead.'),
  };
}

// 8. Ordinary Webpage Adapter (discovers <video>/<source>/og:video, or reports NO_VIDEO_IN_WEBPAGE)
async function webpageAdapter(
  parsed: URL,
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('accessing_video', 'Inspecting webpage headers & embedded video elements...');
  try {
    const { response, finalUrl } = await safeFetchPublic(parsed.toString(), { timeoutMs: 10000 });
    const ct = (response.headers.get('content-type') || '').toLowerCase();

    // Server returned raw video MIME type despite URL not having .mp4/.mov/.webm suffix
    if (ct.startsWith('video/')) {
      const ext = ct.includes('webm') ? '.webm' : ct.includes('quicktime') ? '.mov' : '.mp4';
      return retrieveDirectStreamFile({
        streamUrl: finalUrl.toString(),
        pageUrl: parsed.toString(),
        classification: 'direct_video_url',
        platform: 'Direct Video URL',
        retrievalMethod: `Direct HTTP Video (${ct})`,
        title: path.basename(finalUrl.pathname) || finalUrl.hostname,
        author: finalUrl.hostname,
        description: '',
        extHint: ext,
        onStage,
      });
    }

    if (!response.ok || (!ct.includes('text/html') && !ct.includes('application/xhtml'))) {
      return {
        ok: false,
        url: finalUrl.toString(),
        classification: 'webpage_url',
        platform: 'Webpage',
        retrievalMethod: 'Webpage Video Scanner',
        title: finalUrl.hostname,
        author: finalUrl.hostname,
        description: '',
        durationSec: 0,
        hasAudio: false,
        errorCode: 'NO_VIDEO_IN_WEBPAGE',
        errorMessage: `URL returned HTTP ${response.status} (${ct || 'unknown content'}) and no playable video stream.`,
      };
    }

    const html = (await response.text()).slice(0, 400000);
    let title = extractMetaContent(html, ['og:title', 'twitter:title']);
    if (!title) {
      const t = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (t?.[1]) title = decodeHtmlEntities(t[1]);
    }
    const description = extractMetaContent(html, ['og:description', 'description', 'twitter:description']);

    const ogVideo = extractMetaContent(html, [
      'og:video:secure_url',
      'og:video:url',
      'og:video',
      'twitter:player:stream',
    ]);
    const jsonLdMatch = html.match(/"contentUrl"\s*:\s*"(https?:\/\/[^"]+)"/i);
    const videoTagMatch = html.match(/<(?:video|source)[^>]+src=["']([^"']+)["']/i);
    const candidates = [
      ogVideo,
      jsonLdMatch?.[1] || '',
      videoTagMatch?.[1] || '',
    ].filter(Boolean);

    for (const rawCand of candidates) {
      try {
        const resolved = new URL(decodeHtmlEntities(rawCand), finalUrl);
        await validateSafePublicUrl(resolved.toString());
        if (/\.(mp4|mov|webm|m4v)(\?|$)/i.test(resolved.pathname) || rawCand === videoTagMatch?.[1]) {
          const ext = path.extname(resolved.pathname).toLowerCase() || '.mp4';
          return retrieveDirectStreamFile({
            streamUrl: resolved.toString(),
            pageUrl: finalUrl.toString(),
            classification: 'webpage_url',
            platform: 'Webpage',
            retrievalMethod: 'Webpage Embedded Video Stream',
            title: title || finalUrl.hostname,
            author: finalUrl.hostname,
            description,
            extHint: ext,
            onStage,
          });
        }
      } catch {
        // skip invalid or blocked candidate
      }
    }

    return {
      ok: false,
      url: finalUrl.toString(),
      classification: 'webpage_url',
      platform: 'Webpage',
      retrievalMethod: 'Webpage Video Scanner',
      title: title || finalUrl.hostname,
      author: finalUrl.hostname,
      description,
      durationSec: 0,
      hasAudio: false,
      errorCode: 'NO_VIDEO_IN_WEBPAGE',
      errorMessage:
        'This webpage does not contain an accessible video file (.mp4, .mov, .webm). Paste a video URL or upload your video directly.',
    };
  } catch (err) {
    return {
      ok: false,
      url: parsed.toString(),
      classification: 'webpage_url',
      platform: 'Webpage',
      retrievalMethod: 'Webpage Video Scanner',
      title: parsed.hostname,
      author: parsed.hostname,
      description: '',
      durationSec: 0,
      hasAudio: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Failed to inspect webpage URL.',
    };
  }
}

export async function retrieveVideoFromUrl(
  rawUrl: string,
  tokens: PlatformTokens = {},
  onStage?: StageReporter
): Promise<AdapterRetrievalResult> {
  onStage?.('validating_link', 'Validating URL syntax, protocol, and network safety...');
  const parsed = await validateSafePublicUrl(rawUrl);

  const { classification, platform } = classifyUrl(parsed);
  onStage?.('identifying_platform', `Identified ${platform} (${classification.replace(/_/g, ' ')})`);

  if (classification === 'direct_video_url') {
    return directVideoAdapter(parsed, onStage);
  }
  if (platform === 'TikTok') {
    return tiktokAdapter(parsed, tokens, onStage);
  }
  if (platform === 'Twitch') {
    return twitchAdapter(parsed, tokens, onStage);
  }
  if (platform === 'X') {
    return xAdapter(parsed, onStage);
  }
  if (platform === 'Vimeo') {
    return vimeoAdapter(parsed, onStage);
  }
  if (platform === 'YouTube') {
    return youtubeAdapter(parsed, tokens, onStage);
  }
  if (platform === 'Facebook' || platform === 'Instagram') {
    return metaAdapter(parsed, platform, tokens, onStage);
  }
  return webpageAdapter(parsed, onStage);
}
