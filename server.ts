import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import fsp from 'fs/promises';
import crypto from 'crypto';
import multer from 'multer';
import JSZip from 'jszip';
import type { AnalyzeRequestPayload, GeneratedClip } from './src/types.ts';
import {
  UPLOAD_DIR,
  cleanupAbandonedTempFiles,
  safeResolveInDir,
} from './server/ingestion/security.ts';
import {
  readOrCreateSourceMeta,
  verifyVideoDecodableAndExtractThumb,
} from './server/ingestion/mediaVerify.ts';
import { retrieveVideoFromUrl, type PlatformTokens } from './server/ingestion/adapters.ts';
import {
  buildSrtContent,
  executeSourceClippingPipeline,
  extractFriendlyErrorMessage,
  generateWithModelFallback,
  getGeminiClient,
  renderClipToMp4,
  sanitizeFilename,
} from './server/ingestion/clipPipeline.ts';
import {
  getIngestionJob,
  startIngestionAndClippingJob,
  subscribeToJob,
} from './server/ingestion/jobRunner.ts';

const PORT = Number(process.env.PORT || 3000);
const OAUTH_COOKIE_NAME = 'lalubby_sid';

// Server-side in-memory OAuth session store (never exposes access tokens to browser JS)
const oauthSessions = new Map<string, PlatformTokens>();
const pendingOauthStates = new Map<string, { sid: string; platform: string; createdAt: number }>();

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function getOrCreateSessionId(req: Request, res: Response): string {
  const cookies = parseCookies(req.headers.cookie);
  let sid = cookies[OAUTH_COOKIE_NAME];
  if (!sid || !/^[a-f0-9]{32}$/.test(sid)) {
    sid = crypto.randomBytes(16).toString('hex');
    res.cookie(OAUTH_COOKIE_NAME, sid, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      maxAge: 24 * 60 * 60 * 1000,
    });
  }
  return sid;
}

function getSessionTokens(req: Request): PlatformTokens {
  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[OAUTH_COOKIE_NAME];
  if (!sid) return {};
  return oauthSessions.get(sid) || {};
}

function getAppBaseUrl(): string {
  const envUrl = (process.env.APP_URL || '').trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/$/, '');
  }
  return `http://localhost:${PORT}`;
}

function isSameOriginMutation(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '') as string;
  if (!origin) return true; // non-browser API / curl / same-origin
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host === host;
  } catch {
    return false;
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExt = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext) ? ext : '.mp4';
    cb(null, `${crypto.randomUUID()}${allowedExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/i.test(file.originalname)) {
      cb(null, true);
    } else {
      cb(new Error('Please upload a valid video file (MP4, MOV, WEBM, MKV).'));
    }
  },
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));

  // Clean abandoned temporary files periodically
  void cleanupAbandonedTempFiles();
  const cleanupTimer = setInterval(() => {
    void cleanupAbandonedTempFiles();
  }, 15 * 60 * 1000);
  cleanupTimer.unref();

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, ffmpeg: true });
  });

  // OAuth platform status (never leaks credentials or tokens)
  app.get('/api/auth/platforms', (req: Request, res: Response) => {
    const tokens = getSessionTokens(req);
    res.json({
      platforms: [
        {
          id: 'tiktok',
          name: 'TikTok',
          publicSupport: true,
          oauthConfigured: Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET),
          connected: Boolean(tokens.tiktok),
          missingEnvVars: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
        },
        {
          id: 'twitch',
          name: 'Twitch',
          publicSupport: true,
          oauthConfigured: Boolean(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET),
          connected: Boolean(tokens.twitch),
          missingEnvVars: ['TWITCH_CLIENT_ID', 'TWITCH_CLIENT_SECRET'],
        },
        {
          id: 'x',
          name: 'X (Twitter)',
          publicSupport: true,
          oauthConfigured: Boolean(process.env.X_BEARER_TOKEN),
          connected: Boolean(process.env.X_BEARER_TOKEN),
          missingEnvVars: ['X_BEARER_TOKEN'],
        },
        {
          id: 'youtube',
          name: 'YouTube',
          publicSupport: false,
          oauthConfigured: Boolean(process.env.YOUTUBE_OAUTH_CLIENT_ID && process.env.YOUTUBE_OAUTH_CLIENT_SECRET),
          connected: Boolean(tokens.youtube),
          missingEnvVars: ['YOUTUBE_OAUTH_CLIENT_ID', 'YOUTUBE_OAUTH_CLIENT_SECRET'],
        },
        {
          id: 'meta',
          name: 'Facebook & Instagram',
          publicSupport: false,
          oauthConfigured: Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET),
          connected: Boolean(tokens.meta || process.env.META_ACCESS_TOKEN),
          missingEnvVars: ['META_APP_ID', 'META_APP_SECRET'],
        },
      ],
    });
  });

  // Generate direct OAuth provider authorization URL for popup flow
  app.get('/api/auth/:platform/url', (req: Request, res: Response) => {
    const platform = String(req.params.platform || '').toLowerCase();
    const sid = getOrCreateSessionId(req, res);
    const state = crypto.randomBytes(16).toString('hex');
    const redirectUri = `${getAppBaseUrl()}/auth/callback/${platform}`;

    if (platform === 'twitch') {
      if (!process.env.TWITCH_CLIENT_ID || !process.env.TWITCH_CLIENT_SECRET) {
        res.status(400).json({ error: 'TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET are not configured.' });
        return;
      }
      pendingOauthStates.set(state, { sid, platform, createdAt: Date.now() });
      const params = new URLSearchParams({
        client_id: process.env.TWITCH_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'user:read:email',
        state,
      });
      res.json({ url: `https://id.twitch.tv/oauth2/authorize?${params.toString()}` });
      return;
    }

    if (platform === 'tiktok') {
      if (!process.env.TIKTOK_CLIENT_KEY || !process.env.TIKTOK_CLIENT_SECRET) {
        res.status(400).json({ error: 'TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are not configured.' });
        return;
      }
      pendingOauthStates.set(state, { sid, platform, createdAt: Date.now() });
      const params = new URLSearchParams({
        client_key: process.env.TIKTOK_CLIENT_KEY,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'user.info.basic,video.list',
        state,
      });
      res.json({ url: `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}` });
      return;
    }

    if (platform === 'meta') {
      if (!process.env.META_APP_ID || !process.env.META_APP_SECRET) {
        res.status(400).json({ error: 'META_APP_ID and META_APP_SECRET are not configured.' });
        return;
      }
      pendingOauthStates.set(state, { sid, platform, createdAt: Date.now() });
      const params = new URLSearchParams({
        client_id: process.env.META_APP_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'public_profile,pages_read_engagement,instagram_basic',
        state,
      });
      res.json({ url: `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}` });
      return;
    }

    if (platform === 'youtube') {
      if (!process.env.YOUTUBE_OAUTH_CLIENT_ID || !process.env.YOUTUBE_OAUTH_CLIENT_SECRET) {
        res.status(400).json({
          error: 'YOUTUBE_OAUTH_CLIENT_ID and YOUTUBE_OAUTH_CLIENT_SECRET are not configured.',
        });
        return;
      }
      pendingOauthStates.set(state, { sid, platform, createdAt: Date.now() });
      const params = new URLSearchParams({
        client_id: process.env.YOUTUBE_OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'https://www.googleapis.com/auth/youtube.readonly',
        access_type: 'offline',
        state,
      });
      res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
      return;
    }

    res.status(400).json({ error: 'Unsupported OAuth platform.' });
  });

  app.get(['/auth/callback/:platform', '/auth/callback/:platform/'], async (req: Request, res: Response) => {
    const platform = String(req.params.platform || '').toLowerCase();
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    const pending = pendingOauthStates.get(state);
    pendingOauthStates.delete(state);

    if (!code || !pending || pending.platform !== platform || Date.now() - pending.createdAt > 10 * 60 * 1000) {
      res.status(400).send('<p>Invalid or expired OAuth callback state. Please close this window and retry.</p>');
      return;
    }

    const redirectUri = `${getAppBaseUrl()}/auth/callback/${platform}`;
    try {
      let accessToken = '';
      if (platform === 'twitch' && process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET) {
        const r = await fetch('https://id.twitch.tv/oauth2/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: process.env.TWITCH_CLIENT_ID,
            client_secret: process.env.TWITCH_CLIENT_SECRET,
            code,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }),
        });
        const j = (await r.json()) as { access_token?: string };
        accessToken = j.access_token || '';
      } else if (platform === 'tiktok' && process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET) {
        const r = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_key: process.env.TIKTOK_CLIENT_KEY,
            client_secret: process.env.TIKTOK_CLIENT_SECRET,
            code,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }),
        });
        const j = (await r.json()) as { access_token?: string };
        accessToken = j.access_token || '';
      } else if (platform === 'meta' && process.env.META_APP_ID && process.env.META_APP_SECRET) {
        const params = new URLSearchParams({
          client_id: process.env.META_APP_ID,
          client_secret: process.env.META_APP_SECRET,
          redirect_uri: redirectUri,
          code,
        });
        const r = await fetch(`https://graph.facebook.com/v21.0/oauth/access_token?${params.toString()}`);
        const j = (await r.json()) as { access_token?: string };
        accessToken = j.access_token || '';
      } else if (platform === 'youtube' && process.env.YOUTUBE_OAUTH_CLIENT_ID && process.env.YOUTUBE_OAUTH_CLIENT_SECRET) {
        const r = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: process.env.YOUTUBE_OAUTH_CLIENT_ID,
            client_secret: process.env.YOUTUBE_OAUTH_CLIENT_SECRET,
            code,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }),
        });
        const j = (await r.json()) as { access_token?: string };
        accessToken = j.access_token || '';
      }

      if (!accessToken) {
        res.status(400).send('<p>Could not complete token exchange. Please close this window.</p>');
        return;
      }

      const existing = oauthSessions.get(pending.sid) || {};
      oauthSessions.set(pending.sid, { ...existing, [platform]: accessToken });

      res.send(`
        <html>
          <body>
            <script>
              if (window.opener) {
                window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', platform: ${JSON.stringify(platform)} }, '*');
                window.close();
              } else {
                window.location.href = '/';
              }
            </script>
            <p>Authentication successful. This window will close automatically.</p>
          </body>
        </html>
      `);
    } catch {
      res.status(500).send('<p>OAuth token exchange failed.</p>');
    }
  });

  app.post('/api/auth/:platform/disconnect', (req: Request, res: Response) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const platform = String(req.params.platform || '').toLowerCase() as keyof PlatformTokens;
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[OAUTH_COOKIE_NAME];
    if (sid && oauthSessions.has(sid)) {
      const curr = { ...(oauthSessions.get(sid) || {}) };
      delete curr[platform];
      oauthSessions.set(sid, curr);
    }
    res.json({ ok: true });
  });

  // 1. Unified Ingestion + Auto-Clipping Job API (real-time backend stages)
  app.post('/api/ingest-and-clip', (req: Request, res: Response) => {
    try {
      if (!isSameOriginMutation(req)) {
        res.status(403).json({ error: 'Cross-site request blocked.' });
        return;
      }
      const body = req.body || {};
      const tokens = getSessionTokens(req);
      const job = startIngestionAndClippingJob({
        url: body.url ? String(body.url).trim() : undefined,
        uploadedFileKey: body.uploadedFileKey ? String(body.uploadedFileKey) : undefined,
        uploadedStreamUrl: body.uploadedStreamUrl ? String(body.uploadedStreamUrl) : undefined,
        sourceId: body.sourceId ? String(body.sourceId) : undefined,
        durationSec: body.durationSec ? Number(body.durationSec) : undefined,
        thumbnailUrl: body.thumbnailUrl ? String(body.thumbnailUrl) : undefined,
        title: body.title ? String(body.title) : undefined,
        sourcePlatform: body.sourcePlatform,
        targetClipCount: Number(body.targetClipCount) || 12,
        minDurationSec: Number(body.minDurationSec) || 30,
        maxDurationSec: Number(body.maxDurationSec) || 90,
        targetPlatform: body.targetPlatform || 'TikTok',
        audienceNiche: String(body.audienceNiche || 'General Creators & Viewers'),
        customInstructions: String(body.customInstructions || ''),
        transcriptOrNotes: String(body.transcriptOrNotes || ''),
        tokens,
      });
      res.status(202).json(job);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start job.' });
    }
  });

  app.get('/api/jobs/:jobId', (req: Request, res: Response) => {
    const job = getIngestionJob(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    res.json(job);
  });

  app.get('/api/jobs/:jobId/stream', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    const initial = getIngestionJob(jobId);
    if (!initial) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const sendState = (state: ReturnType<typeof getIngestionJob>) => {
      if (!state) return;
      res.write(`data: ${JSON.stringify(state)}\n\n`);
      if (state.currentStage === 'ready_for_download' || state.currentStage === 'error') {
        res.end();
      }
    };

    sendState(initial);
    if (initial.currentStage === 'ready_for_download' || initial.currentStage === 'error') {
      return;
    }

    const unsubscribe = subscribeToJob(jobId, sendState);
    req.on('close', () => {
      unsubscribe();
    });
  });

  // 2. Link Inspection & Retrieval Endpoint (uses same platform adapters & verification)
  const handleOpenLink = async (req: Request, res: Response) => {
    try {
      const rawUrl = String(req.body?.url || '').trim();
      if (!rawUrl) {
        res.status(400).json({ error: 'Please paste a video or social media URL.' });
        return;
      }

      const tokens = getSessionTokens(req);
      const result = await retrieveVideoFromUrl(rawUrl, tokens);

      res.json({
        url: result.url,
        classification: result.classification,
        platform: result.platform,
        title: result.title,
        author: result.author,
        description: result.description,
        suggestedDurationSec: result.durationSec,
        retrievalMethod: result.retrievalMethod,
        sourceId: result.sourceId,
        thumbnailUrl: result.thumbnailUrl,
        uploadedFileKey: result.uploadedFileKey,
        uploadedStreamUrl: result.uploadedStreamUrl,
        hasAudio: result.hasAudio,
        hasPlayableStream: Boolean(result.ok && result.uploadedFileKey && result.sourceId),
        requiresAuth: result.requiresAuth,
        missingCredentials: result.missingCredentials,
        errorCode: result.errorCode,
        extractionError: result.errorMessage,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL.' });
    }
  };

  app.post('/api/open-link', handleOpenLink);
  app.post('/api/inspect-url', handleOpenLink);

  // 3. Direct File Upload + FFprobe + Frame Decode Verification
  app.post('/api/upload', upload.single('video'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'No video file received.' });
        return;
      }

      const key = req.file.filename;
      const filePath = safeResolveInDir(UPLOAD_DIR, key);

      let sourceId: string;
      let probe;
      const thumbKey = `${path.parse(key).name}.jpg`;
      const thumbPath = safeResolveInDir(UPLOAD_DIR, thumbKey);

      try {
        const meta = await readOrCreateSourceMeta(key, filePath);
        sourceId = meta.sourceId;
        probe = meta.probe;
        await verifyVideoDecodableAndExtractThumb(filePath, thumbPath, probe.durationSec);
      } catch (probeErr) {
        await fsp.unlink(filePath).catch(() => {});
        await fsp.unlink(thumbPath).catch(() => {});
        res.status(400).json({
          error:
            probeErr instanceof Error
              ? probeErr.message
              : 'Uploaded file is not a valid playable video.',
        });
        return;
      }

      res.json({
        uploadedFileKey: key,
        uploadedStreamUrl: `/api/media/${key}`,
        sourceId,
        thumbnailUrl: `/api/media/${thumbKey}`,
        durationSec: Math.round(probe.durationSec),
        width: probe.width,
        height: probe.height,
        hasAudio: probe.hasAudio,
        fileName: req.file.originalname,
        fileSize: req.file.size,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Upload failed.' });
    }
  });

  // 4. Stream verified uploaded/extracted video or thumbnail with HTTP Range support
  app.get('/api/media/:key', async (req: Request, res: Response) => {
    try {
      const key = String(req.params.key || '');
      const filePath = safeResolveInDir(UPLOAD_DIR, key);
      const stat = await fsp.stat(filePath);
      const ext = path.extname(filePath).toLowerCase();

      if (ext === '.jpg' || ext === '.jpeg') {
        res.setHeader('Content-Type', 'image/jpeg');
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      const mimeType =
        ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';
      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
        const chunkSize = end - start + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunkSize,
          'Content-Type': mimeType,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': stat.size,
          'Content-Type': mimeType,
        });
        fs.createReadStream(filePath).pipe(res);
      }
    } catch {
      res.status(404).json({ error: 'Media file not found.' });
    }
  });

  // 5. Direct Analyze Endpoint (shares unified executeSourceClippingPipeline)
  app.post('/api/analyze', async (req: Request, res: Response) => {
    try {
      const payload = req.body as AnalyzeRequestPayload;
      const project = await executeSourceClippingPipeline(payload);
      res.json(project);
    } catch (err) {
      const msg = extractFriendlyErrorMessage(err);
      const status =
        msg.includes('No accessible source video') ||
        msg.includes('unavailable') ||
        msg.includes('Source identity verification failed')
          ? 400
          : msg.includes('Could not extract and validate any playable clips')
            ? 422
            : 500;
      res.status(status).json({ error: msg });
    }
  });

  // 6. AI Editing Assistant (Chat-based clip edits)
  app.post('/api/chat-edit', async (req: Request, res: Response) => {
    try {
      const { instruction, clip } = req.body as { instruction: string; clip: GeneratedClip };
      if (!instruction || !clip) {
        res.status(400).json({ error: 'Instruction and clip data are required.' });
        return;
      }

      const ai = getGeminiClient();
      const response = await generateWithModelFallback(ai, {
        contents: `User editing instruction: "${instruction}"

Current Clip JSON:
${JSON.stringify({
  title: clip.title,
  durationSec: clip.durationSec,
  targetPlatform: clip.targetPlatform,
  caption: clip.caption,
  thumbnailText: clip.thumbnailText,
  storyStructure: clip.storyStructure,
  subtitleStyle: clip.subtitleStyle,
  edits: clip.edits,
  subtitlesCount: clip.subtitles.length,
})}

Apply the user's requested edit directly. Return JSON with:
- assistantMessage: concise explanation of what you changed
- updatedTitle: string (optional if unchanged)
- updatedCaption: string
- updatedHook: string (stronger hook if requested)
- updatedTargetPlatform: string (TikTok | Instagram Reels | YouTube Shorts | Facebook Reels | LinkedIn | X)
- updatedDurationSec: number (between 4 and 90 if duration change requested, otherwise keep ${clip.durationSec})
- subtitlePreset: string (bold-impact | karaoke-amber | clean-studio | high-contrast-box)
- subtitleUppercase: boolean
- silenceRemoval: boolean
- dynamicZoom: boolean`,
        responseMimeType: 'application/json',
      });

      const patch = JSON.parse((response.text || '{}').trim()) as Record<string, unknown>;
      res.json(patch);
    } catch (err) {
      res.status(500).json({ error: extractFriendlyErrorMessage(err) });
    }
  });

  // 7. Download single verified MP4 clip
  app.post('/api/render-clip', async (req: Request, res: Response) => {
    let outPath = '';
    try {
      const clip = req.body?.clip as GeneratedClip;
      if (!clip || !clip.id) {
        res.status(400).json({ error: 'Invalid clip payload.' });
        return;
      }

      outPath = await renderClipToMp4(clip);
      const filename = `${sanitizeFilename(clip.title)}_${clip.durationSec}s.mp4`;
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

      const stream = fs.createReadStream(outPath);
      stream.on('close', () => {
        fsp.unlink(outPath).catch(() => {});
      });
      stream.pipe(res);
    } catch (err) {
      if (outPath) fsp.unlink(outPath).catch(() => {});
      res.status(500).json({ error: err instanceof Error ? err.message : 'Clip rendering failed.' });
    }
  });

  // 8. Batch Download Selected or All Clipped Videos (.zip)
  app.post('/api/export-batch', async (req: Request, res: Response) => {
    const renderedPaths: string[] = [];
    try {
      const clips = (req.body?.clips || []) as GeneratedClip[];
      const archiveName = sanitizeFilename(String(req.body?.archiveName || 'lalubbyclipper_clips'));
      if (!Array.isArray(clips) || clips.length === 0) {
        res.status(400).json({ error: 'Select at least one clip to download.' });
        return;
      }

      const zip = new JSZip();
      const concurrency = 3;
      for (let i = 0; i < clips.length; i += concurrency) {
        const batch = clips.slice(i, i + concurrency);
        const results = await Promise.all(
          batch.map(async (clip, bIdx) => {
            const mp4Path = await renderClipToMp4(clip);
            renderedPaths.push(mp4Path);
            const buf = await fsp.readFile(mp4Path);
            const idxNum = String(i + bIdx + 1).padStart(2, '0');
            const baseName = `${idxNum}_${sanitizeFilename(clip.title)}_${clip.durationSec}s`;
            return { clip, buf, baseName };
          })
        );

        for (const { clip, buf, baseName } of results) {
          zip.file(`${baseName}.mp4`, buf);
          zip.file(`subtitles/${baseName}.srt`, buildSrtContent(clip.subtitles || []));
        }
      }

      zip.file(
        'publishing_pack.json',
        JSON.stringify(
          clips.map((c) => ({
            rank: c.rank,
            sourceId: c.sourceId,
            sourceStartTime: c.startTime,
            sourceEndTime: c.endTime,
            verifiedSourceIntegrity: c.verifiedSourceIntegrity,
            title: c.title,
            platform: c.targetPlatform,
            durationSec: c.durationSec,
            overallScore: c.overallScore,
            caption: c.caption,
            hashtags: c.hashtags,
            hooks: c.hookVariations,
          })),
          null,
          2
        )
      );

      const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${archiveName}.zip"`);
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Batch export failed.' });
    } finally {
      for (const p of renderedPaths) {
        fsp.unlink(p).catch(() => {});
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LALUBBYCLIPPER server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
