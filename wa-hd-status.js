#!/usr/bin/env node
/**
 * wa-hd-status.js
 * Pipeline FFmpeg bersih untuk HD WhatsApp Status.
 * Hasil reverse-engineering: com.risingapps.hdstatusuploader v15.0
 *
 * Library + CLI. Tanpa dependency eksternal.
 */
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';
const VIDEO_CRF = '28';
const VIDEO_MAXRATE = '1440k';
const VIDEO_FPS = 30;
const AUDIO_BITRATE = '128k';
const AUDIO_RATE = '44100';
const JPEG_MAX_SIDE = 1920;
const PHOTO_MAX_BYTES = 450 * 1024;
const PHOTO_QUALITY_START = 100;
const PHOTO_QUALITY_STEP = 6;
const PHOTO_QUALITY_MIN = 10;

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve({ stdout, stderr });
      const err = new Error(`${bin} keluar dengan kode ${code}`);
      err.code = code;
      err.stderr = stderr;
      err.args = args;
      reject(err);
    });
  });
}

async function assertFile(filePath, label = 'file') {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error();
  } catch {
    throw new Error(`${label} tidak ditemukan: ${filePath}`);
  }
}

async function ensureParent(filePath) {
  await mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
}

async function uniquePath(inputPath, suffix, ext) {
  const abs = path.resolve(inputPath);
  const dir = path.dirname(abs);
  const base = path.basename(abs, path.extname(abs));
  let candidate = path.join(dir, `${base}${suffix}${ext}`);
  try {
    await access(candidate);
    candidate = path.join(dir, `${base}${suffix}-${Date.now()}${ext}`);
  } catch {
    // path belum ada
  }
  return candidate;
}

async function probeMedia(filePath) {
  const { stdout } = await run(FFPROBE, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_streams',
    '-show_format',
    filePath,
  ]);
  let data;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new Error(`Gagal membaca metadata media: ${filePath}`);
  }
  const video = (data.streams || []).find((s) => s.codec_type === 'video') || null;
  const audio = (data.streams || []).find((s) => s.codec_type === 'audio') || null;
  const durationSeconds = Number(data.format?.duration ?? video?.duration ?? 0) || 0;
  return { video, audio, durationSeconds, format: data.format || {} };
}

function parseFps(stream) {
  const raw = stream?.r_frame_rate || stream?.avg_frame_rate || '30/1';
  const [num, den] = String(raw).split('/').map(Number);
  if (!num || !den) return VIDEO_FPS;
  return num / den;
}

function fmtSeconds(value) {
  return Number(value).toFixed(3).replace(/\.?0+$/, '') || '0';
}

function scaleFilter(width, height) {
  return width < height ? 'scale=720:-2' : 'scale=-2:720';
}

function evenScaleFilter(width, height) {
  const base = scaleFilter(width, height);
  return `${base},crop=trunc(iw/2)*2:trunc(ih/2)*2`;
}

function photoScaleFilter() {
  const n = JPEG_MAX_SIDE;
  return `scale='if(gt(iw,ih),min(iw,${n}),-2)':'if(gt(iw,ih),-2,min(ih,${n}))':flags=lanczos`;
}

function jpegQualityToQscale(quality) {
  // ffmpeg mjpeg: q:v 2 (terbaik) .. 31 (terburuk)
  return Math.max(2, Math.min(31, Math.round(2 + (100 - quality) * 0.29)));
}

function bufsizeFor(durationSeconds) {
  return Number(durationSeconds) > 5 ? '1450k' : '1000k';
}

async function replaceFile(from, to) {
  await ensureParent(to);
  await copyFile(from, to);
  await unlink(from).catch(() => {});
}

/**
 * Normalisasi video Status WhatsApp ke 720p sisi pendek.
 * @returns {Promise<{outputPath: string, segments: string[], width: number, height: number, durationSeconds: number, splitSeconds: number}>}
 */
export async function processVideoStatus(inputPath, options = {}) {
  await assertFile(inputPath, 'video input');
  const info = await probeMedia(inputPath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan video yang valid (dimensi tidak terbaca)');

  const startSeconds = Number(options.startSeconds ?? 0);
  const splitSeconds = Number(options.splitSeconds ?? 0);
  if (splitSeconds && ![30, 60, 90].includes(splitSeconds)) {
    throw new Error('splitSeconds harus 30, 60, atau 90');
  }
  const totalDuration = Number(options.durationSeconds ?? info.durationSeconds ?? 0);
  if (!totalDuration) throw new Error('Durasi video tidak terbaca; isi options.durationSeconds');
  if (startSeconds >= totalDuration) throw new Error('startSeconds melebihi durasi video');

  const available = totalDuration - startSeconds;
  const segmentCount = splitSeconds ? Math.max(1, Math.ceil(available / splitSeconds)) : 1;
  const baseOutput = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(inputPath, '-hd', '.mp4');
  const outputDir = path.dirname(baseOutput);
  const outputBase = path.basename(baseOutput, path.extname(baseOutput));

  const portrait = width < height;
  const segmentPaths = [];
  let firstMeta = null;

  for (let i = 0; i < segmentCount; i += 1) {
    const segStart = startSeconds + i * (splitSeconds || 0);
    const segDuration = splitSeconds
      ? Math.min(splitSeconds, totalDuration - segStart)
      : Number(options.durationSeconds ?? available);
    if (segDuration <= 0) break;

    const outputPath = segmentCount > 1
      ? path.join(outputDir, `${outputBase}-part${String(i + 1).padStart(2, '0')}.mp4`)
      : baseOutput;
    await ensureParent(outputPath);

    const args = ['-hide_banner', '-y'];
    if (segStart > 0) args.push('-ss', fmtSeconds(segStart));
    args.push('-i', inputPath);

    if (options.watermarkPath) {
      await assertFile(options.watermarkPath, 'watermark');
      args.push('-i', options.watermarkPath);
      const scale = portrait ? 'scale=720:-2' : 'scale=-2:720';
      const graph = `[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][video];[video][logo]overlay=W-w:H-h,${scale}`;
      args.push('-filter_complex', graph);
    } else {
      args.push('-vf', scaleFilter(width, height));
    }

    args.push(
      '-c:v', 'libx264',
      '-crf', VIDEO_CRF,
      '-maxrate', VIDEO_MAXRATE,
      '-bufsize', bufsizeFor(segDuration),
      '-r', String(VIDEO_FPS),
      '-pix_fmt', 'yuv420p',
    );
    if (info.audio) args.push('-c:a', 'aac', '-ar', AUDIO_RATE, '-b:a', AUDIO_BITRATE);
    args.push(
      '-max_muxing_queue_size', '9999',
      '-t', fmtSeconds(segDuration),
      '-movflags', '+faststart',
      outputPath,
    );

    await run(FFMPEG, args);
    segmentPaths.push(outputPath);
    if (!firstMeta) firstMeta = await probeMedia(outputPath);
  }

  if (!segmentPaths.length) throw new Error('Tidak ada segmen yang dihasilkan');

  return {
    outputPath: segmentPaths[0],
    segments: segmentPaths,
    width: firstMeta?.video?.width ?? null,
    height: firstMeta?.video?.height ?? null,
    durationSeconds: totalDuration,
    splitSeconds: splitSeconds || 0,
    segmentCount: segmentPaths.length,
  };
}

/**
 * Kompres foto Status: maks 1920x1920, JPEG kualitas 100 -> 94 -> 88 ... sampai <= maxBytes.
 * @returns {Promise<{outputPath: string, finalQuality: number, sizeBytes: number, width: number, height: number, underLimit: boolean}>}
 */
export async function processPhotoStatus(inputPath, options = {}) {
  await assertFile(inputPath, 'foto input');
  const info = await probeMedia(inputPath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan gambar yang valid');

  const maxBytes = Number(options.maxBytes ?? PHOTO_MAX_BYTES);
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(inputPath, '-hd', '.jpg');
  await ensureParent(outputPath);

  let lastTemp = null;
  let lastQuality = null;
  let lastSize = null;

  for (
    let quality = PHOTO_QUALITY_START;
    quality >= PHOTO_QUALITY_MIN;
    quality -= PHOTO_QUALITY_STEP
  ) {
    const qscale = jpegQualityToQscale(quality);
    const tempPath = `${outputPath}.q${quality}.tmp.jpg`;
    const args = [
      '-hide_banner', '-y',
      '-i', inputPath,
      '-vf', photoScaleFilter(),
      '-q:v', String(qscale),
      '-frames:v', '1',
      '-update', '1',
      tempPath,
    ];
    await run(FFMPEG, args);
    const { size } = await stat(tempPath);

    if (lastTemp) await unlink(lastTemp).catch(() => {});
    lastTemp = tempPath;
    lastQuality = quality;
    lastSize = size;

    if (size <= maxBytes) {
      await replaceFile(tempPath, outputPath);
      const outInfo = await probeMedia(outputPath);
      return {
        outputPath,
        finalQuality: quality,
        qualityScale: qscale,
        sizeBytes: size,
        width: outInfo.video?.width ?? null,
        height: outInfo.video?.height ?? null,
        underLimit: true,
      };
    }
  }

  if (!lastTemp) throw new Error('Kompresi foto gagal');
  await replaceFile(lastTemp, outputPath);
  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    finalQuality: lastQuality,
    qualityScale: jpegQualityToQscale(lastQuality),
    sizeBytes: lastSize,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
    underLimit: false,
  };
}

/**
 * Foto statis -> video Status 720p (default 10 detik).
 * @returns {Promise<{outputPath: string, durationSeconds: number, width: number, height: number}>}
 */
export async function createPhotoVideoStatus(imagePath, options = {}) {
  await assertFile(imagePath, 'foto input');
  const info = await probeMedia(imagePath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan gambar yang valid');

  const durationSeconds = Number(options.durationSeconds ?? 10);
  if (!(durationSeconds > 0)) throw new Error('durationSeconds harus > 0');
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(imagePath, '-story', '.mp4');
  await ensureParent(outputPath);

  const scale = evenScaleFilter(width, height);
  const args = ['-hide_banner', '-y', '-loop', '1', '-i', imagePath];

  if (options.watermarkPath) {
    await assertFile(options.watermarkPath, 'watermark');
    args.push('-loop', '1', '-i', options.watermarkPath);
    const graph = `[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][video];[video][logo]overlay=W-w:H-h,${scale}`;
    args.push('-filter_complex', graph);
  } else {
    args.push('-vf', scale);
  }

  args.push(
    '-t', fmtSeconds(durationSeconds),
    '-r', String(VIDEO_FPS),
    '-c:v', 'libx264',
    '-crf', VIDEO_CRF,
    '-maxrate', VIDEO_MAXRATE,
    '-bufsize', bufsizeFor(durationSeconds),
    '-pix_fmt', 'yuv420p',
    '-an',
    '-movflags', '+faststart',
    outputPath,
  );
  await run(FFMPEG, args);

  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    durationSeconds: outInfo.durationSeconds,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
  };
}

/**
 * Pasang gambar sampul sebagai frame awal video (dan stream thumbnail MP4).
 * @returns {Promise<{outputPath: string, thumbSeconds: number, durationSeconds: number, width: number, height: number}>}
 */
export async function setVideoThumbnail(videoPath, thumbImagePath, options = {}) {
  await assertFile(videoPath, 'video input');
  await assertFile(thumbImagePath, 'thumbnail input');
  const info = await probeMedia(videoPath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan video yang valid');

  const evenWidth = width - (width % 2);
  const evenHeight = height - (height % 2);
  const fps = Math.max(1, Math.min(60, Math.round(parseFps(info.video))));
  const thumbSeconds = Number(options.thumbSeconds ?? 1);
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(videoPath, '-thumb', '.mp4');
  await ensureParent(outputPath);

  const fit = `scale=${evenWidth}:${evenHeight}:force_original_aspect_ratio=decrease,` +
    `pad=${evenWidth}:${evenHeight}:(ow-iw)/2:(oh-ih)/2:color=black,` +
    `format=yuv420p,setsar=1,fps=${fps},crop=trunc(iw/2)*2:trunc(ih/2)*2`;
  const graph = `[0:v]${fit},trim=duration=${fmtSeconds(thumbSeconds)},setpts=PTS-STARTPTS[intro];` +
    `[1:v]${fit},setpts=PTS-STARTPTS[main];` +
    `[intro][main]concat=n=2:v=1:a=0[v]` +
    (info.audio ? `;[1:a]adelay=${Math.round(thumbSeconds * 1000)}:all=1,asetpts=PTS-STARTPTS[a]` : '');

  const args = [
    '-hide_banner', '-y',
    '-loop', '1', '-i', thumbImagePath,
    '-i', videoPath,
    '-filter_complex', graph,
    '-map', '[v]',
  ];
  if (info.audio) args.push('-map', '[a]');
  args.push(
    '-c:v', 'libx264',
    '-crf', VIDEO_CRF,
    '-maxrate', VIDEO_MAXRATE,
    '-bufsize', '1450k',
    '-r', String(fps),
    '-pix_fmt', 'yuv420p',
  );
  if (info.audio) args.push('-c:a', 'aac', '-ar', AUDIO_RATE, '-b:a', AUDIO_BITRATE);
  else args.push('-an');
  args.push('-movflags', '+faststart', outputPath);

  await run(FFMPEG, args);
  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    thumbSeconds,
    durationSeconds: outInfo.durationSeconds,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
  };
}

const HELP = `wa-hd-status — HD WhatsApp Status (FFmpeg, tanpa iklan)

USAGE
  node wa-hd-status.js <command> <input> [options]

COMMANDS
  video <video>              Normalisasi video ke 720p sisi pendek
    --output <file>          Path output (default: <nama>-hd.mp4)
    --watermark <image>      Overlay logo 30% lebar di kanan bawah
    --start <detik>          Mulai dari detik ke-N
    --duration <detik>       Batas durasi output
    --split <30|60|90>       Pecah video panjang menjadi segmen

  photo <image>              Kompres foto JPEG maks 1920x1920
    --output <file>          Path output (default: <nama>-hd.jpg)
    --max-bytes <bytes>      Target ukuran (default: 460800 / 450 KB)

  photo-video <image>        Foto -> video Status 720p
    --output <file>          Path output (default: <nama>-story.mp4)
    --duration <detik>       Durasi klip (default: 10)
    --watermark <image>      Overlay logo 30% lebar

  thumb <video> <image>      Pasang cover sebagai frame awal video
    --output <file>          Path output (default: <nama>-thumb.mp4)
    --seconds <detik>        Durasi frame cover (default: 1)

GLOBAL
  --help                     Tampilkan bantuan ini

CONTOH
  node wa-hd-status.js video in.mp4 --output out.mp4
  node wa-hd-status.js video in.mp4 --watermark logo.png --split 30
  node wa-hd-status.js photo foto.jpg --max-bytes 460800
  node wa-hd-status.js photo-video poster.jpg --duration 10 --watermark logo.png
  node wa-hd-status.js thumb video.mp4 cover.jpg --seconds 1
`;

function parseArgs(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      flags.help = true;
    } else if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      flags._.push(token);
    }
  }
  return flags;
}

function numberOption(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} harus berupa angka`);
  return n;
}

async function main(argv = process.argv.slice(2)) {
  const flags = parseArgs(argv);
  const [command, ...positional] = flags._;

  if (flags.help || !command) {
    process.stdout.write(HELP);
    return;
  }

  if (command === 'video') {
    const input = positional[0];
    if (!input) throw new Error('video butuh path input');
    const result = await processVideoStatus(input, {
      outputPath: flags.output,
      watermarkPath: flags.watermark,
      startSeconds: numberOption(flags.start, '--start'),
      durationSeconds: numberOption(flags.duration, '--duration'),
      splitSeconds: numberOption(flags.split, '--split'),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'photo') {
    const input = positional[0];
    if (!input) throw new Error('photo butuh path input');
    const result = await processPhotoStatus(input, {
      outputPath: flags.output,
      maxBytes: numberOption(flags['max-bytes'], '--max-bytes'),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'photo-video') {
    const input = positional[0];
    if (!input) throw new Error('photo-video butuh path input');
    const result = await createPhotoVideoStatus(input, {
      outputPath: flags.output,
      durationSeconds: numberOption(flags.duration, '--duration'),
      watermarkPath: flags.watermark,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'thumb') {
    const video = positional[0];
    const image = positional[1];
    if (!video || !image) throw new Error('thumb butuh <video> <image>');
    const result = await setVideoThumbnail(video, image, {
      outputPath: flags.output,
      thumbSeconds: numberOption(flags.seconds, '--seconds'),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  throw new Error(`Command tidak dikenal: ${command}. Jalankan --help`);
}

const invokedDirectly = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((err) => {
    const detail = err?.stderr ? `\n${err.stderr.trim().split('\n').slice(-8).join('\n')}` : '';
    process.stderr.write(`error: ${err.message}${detail}\n`);
    process.exitCode = 1;
  });
}

export default {
  processVideoStatus,
  processPhotoStatus,
  createPhotoVideoStatus,
  setVideoThumbnail,
};
