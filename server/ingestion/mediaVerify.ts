import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { UPLOAD_DIR, RENDER_DIR, safeResolveInDir, validateSafePublicUrl } from './security.ts';

const execFileAsync = promisify(execFile);

export interface VideoProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  codecName: string;
  hasVideo: boolean;
  hasAudio: boolean;
  videoDurationSec: number;
  audioDurationSec: number;
  sizeBytes: number;
}

export async function probeVideoFile(filePath: string): Promise<VideoProbeInfo> {
  const stat = await fsp.stat(filePath);
  if (!stat.isFile() || stat.size < 1024) {
    throw new Error('Retrieved file is empty or unreadable.');
  }

  let stdout = '';
  try {
    const res = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration,size:stream=codec_type,codec_name,width,height,duration',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 15000 }
    );
    stdout = res.stdout;
  } catch {
    throw new Error('Video file is corrupted or in an unsupported container format.');
  }

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; size?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      duration?: string;
    }>;
  };

  const streams = parsed.streams || [];
  const videoStream = streams.find(
    (s) => s.codec_type === 'video' && Number(s.width) > 0 && Number(s.height) > 0
  );
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    throw new Error('Retrieved file does not contain a valid video frame stream.');
  }

  const formatDur = Number(parsed.format?.duration || 0);
  const videoDur = Number(videoStream.duration || formatDur || 0);
  const audioDur = audioStream ? Number(audioStream.duration || formatDur || 0) : 0;
  const durationSec = Math.max(formatDur, videoDur);

  if (!Number.isFinite(durationSec) || durationSec < 4) {
    throw new Error('Video duration is invalid, unreadable, or shorter than 4 seconds.');
  }

  return {
    durationSec,
    width: Number(videoStream.width),
    height: Number(videoStream.height),
    codecName: String(videoStream.codec_name || 'unknown'),
    hasVideo: true,
    hasAudio: Boolean(audioStream),
    videoDurationSec: videoDur || durationSec,
    audioDurationSec: audioDur,
    sizeBytes: stat.size,
  };
}

/**
 * Verifies the video can actually be decoded into real pixel frames (catches un-decodable / corrupt files).
 */
export async function verifyVideoDecodableAndExtractThumb(
  videoPath: string,
  outThumbPath: string,
  durationSec: number
): Promise<void> {
  const seekSec = Math.min(1, Math.max(0, Math.floor(durationSec / 4)));
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-ss',
        String(seekSec),
        '-i',
        videoPath,
        '-vframes',
        '1',
        '-f',
        'image2',
        '-q:v',
        '3',
        outThumbPath,
      ],
      { timeout: 15000 }
    );
    const thumbStat = await fsp.stat(outThumbPath).catch(() => null);
    if (!thumbStat || thumbStat.size < 200) {
      throw new Error('Failed to decode visual frames from the video.');
    }
  } catch {
    throw new Error('The retrieved video stream could not be decoded into visual frames.');
  }
}

export async function computeFileSourceId(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(`src-${hash.digest('hex').slice(0, 16)}`));
    stream.on('error', reject);
  });
}

export async function readOrCreateSourceMeta(
  fileKey: string,
  filePath: string
): Promise<{ sourceId: string; probe: VideoProbeInfo }> {
  const metaPath = safeResolveInDir(UPLOAD_DIR, `${fileKey}.meta.json`);
  try {
    const raw = await fsp.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as { sourceId?: string; probe?: VideoProbeInfo };
    if (parsed.sourceId && parsed.probe?.hasVideo) {
      return { sourceId: parsed.sourceId, probe: parsed.probe };
    }
  } catch {
    // compute fresh metadata
  }
  const probe = await probeVideoFile(filePath);
  const sourceId = await computeFileSourceId(filePath);
  await fsp.writeFile(metaPath, JSON.stringify({ sourceId, probe }), 'utf8');
  return { sourceId, probe };
}

export async function downloadHlsStreamToMp4(
  m3u8Url: string,
  outMp4Path: string,
  maxDurationSec = 3600,
  refererHeader?: string
): Promise<void> {
  await validateSafePublicUrl(m3u8Url);
  const headerArg = refererHeader ? `Referer: ${refererHeader}\r\nUser-Agent: Mozilla/5.0\r\n` : 'User-Agent: Mozilla/5.0\r\n';
  const args = [
    '-y',
    '-headers',
    headerArg,
    '-i',
    m3u8Url,
    '-t',
    String(maxDurationSec),
    '-c',
    'copy',
    '-bsf:a',
    'aac_adtstoasc',
    '-movflags',
    '+faststart',
    outMp4Path,
  ];
  try {
    await execFileAsync('ffmpeg', args, { timeout: 120000 });
  } catch {
    // Retry with lightweight transcode if bitstream filter or codec requires re-mux
    const fallbackOut = path.resolve(RENDER_DIR, `${crypto.randomUUID()}.mp4`);
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-headers',
          headerArg,
          '-i',
          m3u8Url,
          '-t',
          String(Math.min(maxDurationSec, 1800)),
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '23',
          '-c:a',
          'aac',
          '-movflags',
          '+faststart',
          fallbackOut,
        ],
        { timeout: 120000 }
      );
      await fsp.rename(fallbackOut, outMp4Path);
    } catch {
      await fsp.unlink(fallbackOut).catch(() => {});
      await fsp.unlink(outMp4Path).catch(() => {});
      throw new Error('Could not retrieve or decode HLS video stream.');
    }
  }
}
