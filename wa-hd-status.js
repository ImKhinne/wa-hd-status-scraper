#!/usr/bin/env node
/**
 * wa-hd-status.js
 * Pipeline FFmpeg bersih untuk HD WhatsApp Status.
 *
 * Dua preset hasil reverse-engineering:
 *   - purestatus : com.damtechdesigns.purepixel v2026.20 (PureStatus Premium)
 *   - risingapps : com.risingapps.hdstatusuploader v15.0 (Upload HD Status)
 *
 * Library + CLI. Tanpa dependency eksternal.
 */
import { spawn } from 'node:child_process';
import { access, copyFile, mkdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FFMPEG = 'ffmpeg';
const FFPROBE = 'ffprobe';

const PRESETS = {
  purestatus: {
    label: 'PureStatus v2026.20',
    splitAllowed: [30, 60],
    video: {
      maxLongHD: 1280,
      maxLongFHD: 1920,
      fps: '29.97',
      crf: '23',
      maxrateHD: '1900k',
      maxrateFHD: '3800k',
      bufferFactor: 1.5,
      audioBitrate: '128k',
      audioRate: '44100',
      watermark: { mode: 'fixed', width: 288 },
      colorTags: ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'],
    },
    photo: { maxLong: 1920, quality: 100, step: 6, minQuality: 6, maxBytes: null },
    photoVideo: { durationSeconds: 5, crf: '23', maxrate: '1600k', fps: '30' },
    audio: { wavRate: '48000', wavChannels: '2', aacBitrate: '128k', aacRate: '44100' },
  },
  risingapps: {
    label: 'RisingApps v15.0',
    splitAllowed: [30, 60, 90],
    video: {
      shortSide: 720,
      fps: '30',
      crf: '21',
      maxrate: '1440k',
      bufsizeSmall: '1000k',
      bufsizeLarge: '1450k',
      bufsizeThresholdSeconds: 5,
      audioBitrate: '65k',
      audioRate: '44100',
      watermark: { mode: 'fraction', value: 0.3 },
      colorTags: [],
    },
    photo: { maxLong: 1920, quality: 100, step: 6, minQuality: 6, maxBytes: 450 * 1024 },
    photoVideo: { durationSeconds: 5, crf: '21', maxrate: '1440k', fps: '30' },
    audio: { aacBitrate: '65k', aacRate: '44100' },
  },
};

const DEFAULT_PRESET = 'purestatus';

function resolvePreset(name) {
  const key = String(name || DEFAULT_PRESET).toLowerCase();
  const preset = PRESETS[key];
  if (!preset) {
    throw new Error(`Preset tidak dikenal: ${name}. Pilih: ${Object.keys(PRESETS).join(', ')}`);
  }
  return { key, preset };
}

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
  if (!num || !den) return 30;
  return num / den;
}

function fmtSeconds(value) {
  return Number(value).toFixed(3).replace(/\.?0+$/, '') || '0';
}

function even(value) {
  const n = Math.max(2, Math.round(Number(value) || 0));
  return n - (n % 2);
}

function bufsizeFor(preset, maxrate, durationSeconds) {
  if (preset.video.bufferFactor) {
    const kb = parseInt(maxrate, 10);
    return `${Math.round(kb * preset.video.bufferFactor)}k`;
  }
  return Number(durationSeconds) > preset.video.bufsizeThresholdSeconds
    ? preset.video.bufsizeLarge
    : preset.video.bufsizeSmall;
}

function photoScaleFilter(maxLong) {
  return `scale='if(gt(iw,ih),min(iw,${maxLong}),-2)':'if(gt(iw,ih),-2,min(ih,${maxLong}))':flags=lanczos`;
}

function jpegQualityToQscale(quality) {
  // ffmpeg mjpeg: q:v 2 (terbaik) .. 31 (terburuk)
  return Math.max(2, Math.min(31, Math.round(2 + (100 - quality) * 0.29)));
}

async function replaceFile(from, to) {
  await ensureParent(to);
  await copyFile(from, to);
  await unlink(from).catch(() => {});
}

function baseVideoChain(width, height, presetKey, preset, { aspect, quality, photoMode } = {}) {
  if (presetKey === 'purestatus') {
    const long = String(quality).toLowerCase() === 'hd'
      ? preset.video.maxLongHD
      : preset.video.maxLongFHD;
    if (photoMode) {
      // PureStatus: skala foto agar sisi panjang <= 1920, tanpa crop 9:16.
      return `scale='if(gt(iw,ih),min(iw,${long}),-2)':'if(gt(iw,ih),-2,min(ih,${long}))':flags=lanczos,` +
        'crop=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1';
    }
    if (String(aspect).toLowerCase() === 'fit') {
      return `scale='if(gt(iw,ih),${long},-2)':'if(gt(iw,ih),-2,${long})':flags=lanczos,` +
        'crop=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1';
    }
    const short = even((long * 9) / 16);
    if (width < height) {
      return `scale=${short}:${long}:force_original_aspect_ratio=increase,` +
        `crop=${short}:${long},setsar=1`;
    }
    return `scale=${long}:${short}:force_original_aspect_ratio=increase,` +
      `crop=${long}:${short},setsar=1`;
  }
  const side = preset.video.shortSide;
  const scale = width < height ? `scale=${side}:-2` : `scale=-2:${side}`;
  return `${scale}:flags=lanczos,crop=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1`;
}

/**
 * Bangun argumen filter untuk satu input video/foto.
 * @returns {{filters: string[], extraInputs: string[], videoMap: string}}
 */
function buildVideoGraph({ width, height, presetKey, preset, aspect, quality, hdr, photoMode, watermarkPath }) {
  const filters = [];
  const extraInputs = [];
  const chain = baseVideoChain(width, height, presetKey, preset, { aspect, quality, photoMode });

  let current = '[0:v]';
  if (hdr && preset.video.colorTags?.length) {
    filters.push('[0:v]zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,' +
      'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,setsar=1[base0]');
    current = '[base0]';
  }
  filters.push(`${current}${chain}[vbase0]`);

  if (watermarkPath) {
    extraInputs.push('-i', watermarkPath);
    const wm = preset.video.watermark;
    if (wm.mode === 'fixed') {
      filters.push(`[1:v]format=rgba,scale=${wm.width}:-1[logo]`);
      filters.push(`[vbase0][logo]overlay=W-w:H-h[vout]`);
    } else {
      filters.push(`[1][vbase0]scale2ref=w=iw*${wm.value}:h=ow/mdar[logo][vref]`);
      filters.push(`[vref][logo]overlay=W-w:H-h[vout]`);
    }
    return { filters, extraInputs, videoMap: '[vout]' };
  }

  filters.push('[vbase0]format=yuv420p[vout]');
  return { filters, extraInputs, videoMap: '[vout]' };
}

function videoCodecArgs(preset, presetKey, durationSeconds, quality) {
  const v = preset.video;
  const maxrate = presetKey === 'purestatus'
    ? (String(quality).toLowerCase() === 'hd' ? v.maxrateHD : v.maxrateFHD)
    : v.maxrate;
  const args = [
    '-c:v', 'libx264',
    '-crf', v.crf,
    '-maxrate', maxrate,
    '-bufsize', bufsizeFor(preset, maxrate, durationSeconds),
    '-r', v.fps,
    '-pix_fmt', 'yuv420p',
  ];
  if (v.colorTags?.length) args.push(...v.colorTags);
  return args;
}

/**
 * Normalisasi video Status WhatsApp.
 * @returns {Promise<{outputPath: string, segments: string[], width: number, height: number, durationSeconds: number, splitSeconds: number, preset: string}>}
 */
export async function processVideoStatus(inputPath, options = {}) {
  await assertFile(inputPath, 'video input');
  const { key: presetKey, preset } = resolvePreset(options.preset);
  const info = await probeMedia(inputPath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan video yang valid (dimensi tidak terbaca)');

  const startSeconds = Number(options.startSeconds ?? 0);
  const splitSeconds = Number(options.splitSeconds ?? 0);
  if (splitSeconds && !preset.splitAllowed.includes(splitSeconds)) {
    throw new Error(`splitSeconds harus ${preset.splitAllowed.join(', ')} untuk preset ${presetKey}`);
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

    const graph = buildVideoGraph({
      width,
      height,
      presetKey,
      preset,
      aspect: options.aspect,
      quality: options.quality,
      hdr: options.hdr,
      watermarkPath: options.watermarkPath,
    });
    if (options.watermarkPath) await assertFile(options.watermarkPath, 'watermark');

    const args = ['-hide_banner', '-y'];
    if (segStart > 0) args.push('-ss', fmtSeconds(segStart));
    args.push('-i', inputPath, ...graph.extraInputs);
    args.push('-filter_complex', graph.filters.join(';'));
    args.push('-map', graph.videoMap);
    if (info.audio) args.push('-map', '0:a?');

    args.push(...videoCodecArgs(preset, presetKey, segDuration, options.quality));
    if (info.audio) {
      args.push('-c:a', 'aac', '-ar', preset.video.audioRate, '-b:a', preset.video.audioBitrate);
    } else {
      args.push('-an');
    }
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
    preset: presetKey,
    width: firstMeta?.video?.width ?? null,
    height: firstMeta?.video?.height ?? null,
    durationSeconds: totalDuration,
    splitSeconds: splitSeconds || 0,
    segmentCount: segmentPaths.length,
  };
}

/**
 * Kompres foto Status.
 * @returns {Promise<{outputPath: string, preset: string, finalQuality: number, sizeBytes: number, width: number, height: number, underLimit: boolean}>}
 */
export async function processPhotoStatus(inputPath, options = {}) {
  await assertFile(inputPath, 'foto input');
  const { key: presetKey, preset } = resolvePreset(options.preset);
  const info = await probeMedia(inputPath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan gambar yang valid');

  const photo = preset.photo;
  const maxBytes = options.maxBytes !== undefined ? Number(options.maxBytes) : photo.maxBytes;
  const maxLong = Number(options.maxSide ?? photo.maxLong);
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(inputPath, '-hd', '.jpg');
  await ensureParent(outputPath);

  let lastTemp = null;
  let lastQuality = null;
  let lastSize = null;

  for (
    let quality = photo.quality;
    quality >= photo.minQuality;
    quality -= (photo.step || 0)
  ) {
    const qscale = jpegQualityToQscale(quality);
    const tempPath = `${outputPath}.q${quality}.tmp.jpg`;
    const args = [
      '-hide_banner', '-y',
      '-i', inputPath,
      '-vf', photoScaleFilter(maxLong),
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

    if (maxBytes == null || size <= maxBytes) {
      await replaceFile(tempPath, outputPath);
      const outInfo = await probeMedia(outputPath);
      return {
        outputPath,
        preset: presetKey,
        finalQuality: quality,
        qualityScale: qscale,
        sizeBytes: size,
        width: outInfo.video?.width ?? null,
        height: outInfo.video?.height ?? null,
        underLimit: maxBytes == null ? true : size <= maxBytes,
      };
    }
    if (!photo.step) break;
  }

  if (!lastTemp) throw new Error('Kompresi foto gagal');
  await replaceFile(lastTemp, outputPath);
  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    preset: presetKey,
    finalQuality: lastQuality,
    qualityScale: jpegQualityToQscale(lastQuality),
    sizeBytes: lastSize,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
    underLimit: false,
  };
}

/**
 * Foto statis -> video Status (PureStatus 5 detik, crf 23 maxrate 1600k).
 * @returns {Promise<{outputPath: string, preset: string, durationSeconds: number, width: number, height: number}>}
 */
export async function createPhotoVideoStatus(imagePath, options = {}) {
  await assertFile(imagePath, 'foto input');
  const { key: presetKey, preset } = resolvePreset(options.preset);
  const info = await probeMedia(imagePath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan gambar yang valid');

  const pv = preset.photoVideo;
  const durationSeconds = Number(options.durationSeconds ?? pv.durationSeconds);
  if (!(durationSeconds > 0)) throw new Error('durationSeconds harus > 0');
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(imagePath, '-story', '.mp4');
  await ensureParent(outputPath);

  const graph = buildVideoGraph({
    width,
    height,
    presetKey,
    preset,
    aspect: options.aspect,
    quality: options.quality,
    hdr: false,
    photoMode: true,
    watermarkPath: options.watermarkPath,
  });
  if (options.watermarkPath) await assertFile(options.watermarkPath, 'watermark');

  const args = ['-hide_banner', '-y', '-loop', '1', '-t', fmtSeconds(durationSeconds), '-i', imagePath];
  args.push(...graph.extraInputs);
  args.push('-filter_complex', graph.filters.join(';'));
  args.push('-map', graph.videoMap);
  args.push(
    '-c:v', 'libx264',
    '-crf', pv.crf,
    '-maxrate', pv.maxrate,
    '-bufsize', bufsizeFor(preset, pv.maxrate, durationSeconds),
    '-r', pv.fps,
    '-pix_fmt', 'yuv420p',
    '-an',
    '-movflags', '+faststart',
    outputPath,
  );
  await run(FFMPEG, args);

  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    preset: presetKey,
    durationSeconds: outInfo.durationSeconds,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
  };
}

/**
 * Gambar statis + audio -> video Status dengan track audio.
 * PureStatus mengubah audio ke WAV 48k stereo lalu mux AAC saat render story.
 * @returns {Promise<{outputPath: string, preset: string, durationSeconds: number, width: number, height: number, hasAudio: boolean}>}
 */
export async function createAudioVideoStatus(imagePath, audioPath, options = {}) {
  await assertFile(imagePath, 'foto input');
  await assertFile(audioPath, 'audio input');
  const { key: presetKey, preset } = resolvePreset(options.preset);
  const imageInfo = await probeMedia(imagePath);
  const { width, height } = imageInfo.video || {};
  if (!width || !height) throw new Error('Input gambar tidak valid');
  const audioInfo = await probeMedia(audioPath);
  if (!audioInfo.audio) throw new Error('Input audio tidak memiliki stream audio');

  const durationSeconds = Number(
    options.durationSeconds ?? audioInfo.durationSeconds ?? preset.photoVideo.durationSeconds,
  );
  if (!(durationSeconds > 0)) throw new Error('durationSeconds harus > 0');
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(imagePath, '-audio', '.mp4');
  await ensureParent(outputPath);

  const graph = buildVideoGraph({
    width,
    height,
    presetKey,
    preset,
    aspect: options.aspect,
    quality: options.quality,
    hdr: false,
    photoMode: true,
    watermarkPath: options.watermarkPath,
  });
  if (options.watermarkPath) await assertFile(options.watermarkPath, 'watermark');

  const args = ['-hide_banner', '-y', '-loop', '1', '-t', fmtSeconds(durationSeconds), '-i', imagePath];
  args.push(...graph.extraInputs);
  args.push('-i', audioPath);
  args.push('-filter_complex', graph.filters.join(';'));
  args.push('-map', graph.videoMap, '-map', `${graph.extraInputs.length / 2 + 1}:a`);
  args.push(
    '-c:v', 'libx264',
    '-crf', preset.photoVideo.crf,
    '-maxrate', preset.photoVideo.maxrate,
    '-bufsize', bufsizeFor(preset, preset.photoVideo.maxrate, durationSeconds),
    '-r', preset.photoVideo.fps,
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-ar', preset.audio.aacRate,
    '-b:a', preset.audio.aacBitrate,
    '-shortest',
    '-movflags', '+faststart',
    outputPath,
  );
  await run(FFMPEG, args);

  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    preset: presetKey,
    durationSeconds: outInfo.durationSeconds,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
    hasAudio: Boolean(outInfo.audio),
  };
}

/**
 * Pasang gambar sampul sebagai frame awal video (dan stream thumbnail MP4).
 * @returns {Promise<{outputPath: string, preset: string, thumbSeconds: number, durationSeconds: number, width: number, height: number}>}
 */
export async function setVideoThumbnail(videoPath, thumbImagePath, options = {}) {
  await assertFile(videoPath, 'video input');
  await assertFile(thumbImagePath, 'thumbnail input');
  const { key: presetKey, preset } = resolvePreset(options.preset);
  const info = await probeMedia(videoPath);
  const { width, height } = info.video || {};
  if (!width || !height) throw new Error('Input bukan video yang valid');

  const evenWidth = even(width);
  const evenHeight = even(height);
  const fps = Math.max(1, Math.min(60, Math.round(parseFps(info.video))));
  const thumbSeconds = Number(options.thumbSeconds ?? 1);
  const outputPath = options.outputPath
    ? path.resolve(options.outputPath)
    : await uniquePath(videoPath, '-thumb', '.mp4');
  await ensureParent(outputPath);

  const fit = `scale=${evenWidth}:${evenHeight}:force_original_aspect_ratio=decrease,` +
    `pad=${evenWidth}:${evenHeight}:(ow-iw)/2:(oh-ih)/2:color=black,` +
    'format=yuv420p,setsar=1,fps=' + fps + ',crop=trunc(iw/2)*2:trunc(ih/2)*2';
  const graph = `[0:v]${fit},trim=duration=${fmtSeconds(thumbSeconds)},setpts=PTS-STARTPTS[intro];` +
    `[1:v]${fit},setpts=PTS-STARTPTS[main];` +
    '[intro][main]concat=n=2:v=1:a=0[v]' +
    (info.audio ? `;[1:a]adelay=${Math.round(thumbSeconds * 1000)}:all=1,asetpts=PTS-STARTPTS[a]` : '');

  const args = ['-hide_banner', '-y', '-loop', '1', '-i', thumbImagePath, '-i', videoPath];
  args.push('-filter_complex', graph, '-map', '[v]');
  if (info.audio) args.push('-map', '[a]');
  args.push(...videoCodecArgs(preset, presetKey, thumbSeconds, options.quality));
  if (info.audio) args.push('-c:a', 'aac', '-ar', preset.video.audioRate, '-b:a', preset.video.audioBitrate);
  else args.push('-an');
  args.push('-movflags', '+faststart', outputPath);

  await run(FFMPEG, args);
  const outInfo = await probeMedia(outputPath);
  return {
    outputPath,
    preset: presetKey,
    thumbSeconds,
    durationSeconds: outInfo.durationSeconds,
    width: outInfo.video?.width ?? null,
    height: outInfo.video?.height ?? null,
  };
}

const HELP = `wa-hd-status — HD WhatsApp Status (FFmpeg, tanpa iklan)

USAGE
  node wa-hd-status.js <command> <input> [options]
  node wa-hd-status.js --preset <purestatus|risingapps> <command> <input> [options]

PRESET
  purestatus   PureStatus v2026.20  (default): FHD 1080p/1920, crf 23, maxrate 3800k
  risingapps   RisingApps v15.0    : sisi pendek 720, crf 21, maxrate 1440k

COMMANDS
  video <video>              Normalisasi video ke target preset
    --preset <name>          purestatus (default) atau risingapps
    --output <file>          Path output (default: <nama>-hd.mp4)
    --watermark <image>      Overlay logo kanan bawah
    --start <detik>          Mulai dari detik ke-N
    --duration <detik>       Batas durasi output
    --split <detik>          Pecah (purestatus 30/60, risingapps 30/60/90)
    --quality <fhd|hd>       PureStatus: FHD 1920 atau HD 1280 sisi panjang
    --aspect <9:16|fit>      PureStatus: crop 9:16 (default) atau letterbox
    --hdr                    PureStatus: tonemap HDR -> SDR BT.709

  photo <image>              Kompres foto JPEG
    --preset <name>          preset
    --output <file>          Path output (default: <nama>-hd.jpg)
    --max-bytes <bytes>      Target ukuran (risingapps default 460800 / 450 KB)
    --max-side <px>          Sisi panjang maksimum (default 1920)

  photo-video <image>        Foto -> video Status (5 detik)
    --preset <name>          preset
    --output <file>          Path output (default: <nama>-story.mp4)
    --duration <detik>       Durasi klip (default 5)
    --watermark <image>      Overlay logo

  audio-video <image> <audio>  Gambar + audio -> video Status
    --preset <name>          preset
    --output <file>          Path output (default: <nama>-audio.mp4)
    --duration <detik>       Durasi (default: durasi audio)
    --watermark <image>      Overlay logo

  thumb <video> <image>      Pasang cover sebagai frame awal video
    --preset <name>          preset
    --output <file>          Path output (default: <nama>-thumb.mp4)
    --seconds <detik>        Durasi frame cover (default: 1)

GLOBAL
  --help                     Tampilkan bantuan ini

CONTOH
  node wa-hd-status.js video in.mp4 --preset purestatus --quality fhd --split 30
  node wa-hd-status.js video in.mp4 --preset risingapps --watermark logo.png
  node wa-hd-status.js photo foto.jpg --preset risingapps --max-bytes 460800
  node wa-hd-status.js photo-video poster.jpg --preset purestatus --watermark logo.png
  node wa-hd-status.js audio-video poster.jpg lagu.mp3 --preset purestatus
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

  const preset = flags.preset || DEFAULT_PRESET;

  if (command === 'video') {
    const input = positional[0];
    if (!input) throw new Error('video butuh path input');
    const result = await processVideoStatus(input, {
      preset,
      outputPath: flags.output,
      watermarkPath: flags.watermark,
      startSeconds: numberOption(flags.start, '--start'),
      durationSeconds: numberOption(flags.duration, '--duration'),
      splitSeconds: numberOption(flags.split, '--split'),
      quality: flags.quality,
      aspect: flags.aspect,
      hdr: Boolean(flags.hdr),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'photo') {
    const input = positional[0];
    if (!input) throw new Error('photo butuh path input');
    const result = await processPhotoStatus(input, {
      preset,
      outputPath: flags.output,
      maxBytes: numberOption(flags['max-bytes'], '--max-bytes'),
      maxSide: numberOption(flags['max-side'], '--max-side'),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'photo-video') {
    const input = positional[0];
    if (!input) throw new Error('photo-video butuh path input');
    const result = await createPhotoVideoStatus(input, {
      preset,
      outputPath: flags.output,
      durationSeconds: numberOption(flags.duration, '--duration'),
      watermarkPath: flags.watermark,
      aspect: flags.aspect,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'audio-video') {
    const image = positional[0];
    const audio = positional[1];
    if (!image || !audio) throw new Error('audio-video butuh <image> <audio>');
    const result = await createAudioVideoStatus(image, audio, {
      preset,
      outputPath: flags.output,
      durationSeconds: numberOption(flags.duration, '--duration'),
      watermarkPath: flags.watermark,
      aspect: flags.aspect,
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  if (command === 'thumb') {
    const video = positional[0];
    const image = positional[1];
    if (!video || !image) throw new Error('thumb butuh <video> <image>');
    const result = await setVideoThumbnail(video, image, {
      preset,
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
  PRESETS,
  processVideoStatus,
  processPhotoStatus,
  createPhotoVideoStatus,
  createAudioVideoStatus,
  setVideoThumbnail,
};
