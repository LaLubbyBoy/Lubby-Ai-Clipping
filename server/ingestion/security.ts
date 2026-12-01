import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import dns from 'dns/promises';
import net from 'net';

export const UPLOAD_DIR = path.resolve('/tmp/lalubby_uploads');
export const RENDER_DIR = path.resolve('/tmp/lalubby_renders');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(RENDER_DIR, { recursive: true });

export function safeResolveInDir(baseDir: string, filename: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
    throw new Error('Invalid file identifier.');
  }
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Access denied outside media directory.');
  }
  return resolved;
}

export function isPrivateOrBlockedIp(ip: string): boolean {
  const cleaned = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(cleaned)) {
    const lower = cleaned.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
    return false;
  }
  return true;
}

export function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !lower ||
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isPrivateOrBlockedIp(lower);
  }
  return false;
}

export async function validateSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('The submitted URL is malformed or invalid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error('Private or local network URLs are not permitted.');
  }

  // Verify DNS resolution does not map to a private/loopback/metadata IP
  try {
    const records = await dns.lookup(parsed.hostname, { all: true });
    if (!records || records.length === 0) {
      throw new Error('Could not resolve host address.');
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address)) {
        throw new Error('Resolved host points to a restricted network address.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('restricted network')) {
      throw err;
    }
    throw new Error(`Unable to reach host "${parsed.hostname}". Check the URL and try again.`);
  }

  return parsed;
}

export async function safeFetchPublic(
  rawUrl: string,
  options?: {
    timeoutMs?: number;
    headers?: Record<string, string>;
    method?: 'GET' | 'HEAD';
  }
): Promise<{ response: globalThis.Response; finalUrl: URL }> {
  const timeoutMs = options?.timeoutMs ?? 10000;
  let currentUrl = await validateSafePublicUrl(rawUrl);

  for (let hop = 0; hop < 5; hop++) {
    const resp = await fetch(currentUrl.toString(), {
      method: options?.method || 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        ...(options?.headers || {}),
      },
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) break;
      const nextUrl = new URL(location, currentUrl);
      currentUrl = await validateSafePublicUrl(nextUrl.toString());
      continue;
    }

    return { response: resp, finalUrl: currentUrl };
  }

  throw new Error('Too many redirects while accessing the video URL.');
}

export interface StreamDownloadResult {
  ok: boolean;
  bytesWritten: number;
  contentType: string;
  finalUrl: string;
  error?: string;
}

export async function downloadRemoteFileSafely(
  rawUrl: string,
  destPath: string,
  maxBytes: number,
  headers?: Record<string, string>,
  timeoutMs = 60000
): Promise<StreamDownloadResult> {
  try {
    const { response, finalUrl } = await safeFetchPublic(rawUrl, {
      timeoutMs,
      headers,
    });
    const contentType = (response.headers.get('content-type') || '').toLowerCase();

    if (!response.ok || !response.body) {
      return {
        ok: false,
        bytesWritten: 0,
        contentType,
        finalUrl: finalUrl.toString(),
        error: `Source server returned HTTP ${response.status} while downloading video.`,
      };
    }

    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      return {
        ok: false,
        bytesWritten: 0,
        contentType,
        finalUrl: finalUrl.toString(),
        error: `Video file exceeds the ${Math.round(maxBytes / (1024 * 1024))}MB retrieval limit.`,
      };
    }

    if (
      contentType.includes('text/html') ||
      contentType.includes('application/json') ||
      contentType.includes('text/plain')
    ) {
      return {
        ok: false,
        bytesWritten: 0,
        contentType,
        finalUrl: finalUrl.toString(),
        error: `URL returned ${contentType} instead of video media.`,
      };
    }

    const reader = response.body.getReader();
    const out = fs.createWriteStream(destPath);
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            reader.cancel().catch(() => {});
            out.destroy();
            await fsp.unlink(destPath).catch(() => {});
            return {
              ok: false,
              bytesWritten: total,
              contentType,
              finalUrl: finalUrl.toString(),
              error: `Video download exceeded ${Math.round(maxBytes / (1024 * 1024))}MB limit.`,
            };
          }
          if (!out.write(value)) {
            await new Promise<void>((resolve) => out.once('drain', resolve));
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve());
        out.on('error', reject);
      });
    } catch (streamErr) {
      reader.cancel().catch(() => {});
      out.destroy();
      await fsp.unlink(destPath).catch(() => {});
      return {
        ok: false,
        bytesWritten: total,
        contentType,
        finalUrl: finalUrl.toString(),
        error:
          streamErr instanceof Error
            ? `Network interruption during video retrieval: ${streamErr.message}`
            : 'Network interruption during video retrieval.',
      };
    }

    if (total < 1024) {
      await fsp.unlink(destPath).catch(() => {});
      return {
        ok: false,
        bytesWritten: total,
        contentType,
        finalUrl: finalUrl.toString(),
        error: 'Retrieved video file was empty or truncated.',
      };
    }

    return {
      ok: true,
      bytesWritten: total,
      contentType,
      finalUrl: finalUrl.toString(),
    };
  } catch (err) {
    await fsp.unlink(destPath).catch(() => {});
    return {
      ok: false,
      bytesWritten: 0,
      contentType: '',
      finalUrl: rawUrl,
      error: err instanceof Error ? err.message : 'Failed to retrieve video stream.',
    };
  }
}

export async function cleanupAbandonedTempFiles(maxAgeMs = 2 * 60 * 60 * 1000): Promise<void> {
  const cutoff = Date.now() - maxAgeMs;
  for (const dir of [UPLOAD_DIR, RENDER_DIR]) {
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const fullPath = path.join(dir, entry.name);
        const stat = await fsp.stat(fullPath).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) {
          await fsp.unlink(fullPath).catch(() => {});
        }
      }
    } catch {
      // ignore cleanup errors
    }
  }
}
