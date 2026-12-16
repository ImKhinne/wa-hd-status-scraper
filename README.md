# WA HD Status Scraper

Modul JavaScript/Node.js dan catatan reverse-engineering untuk pipeline **HD WhatsApp
Status**, dibangun ulang dari dua aplikasi:

- **PureStatus v2026.20** (`com.damtechdesigns.purepixel`) — preset `purestatus` (default)
- **Upload High Quality Status v15.0** (`com.risingapps.hdstatusuploader`) — preset `risingapps`

Fokus proyek: FFmpeg bersih, tanpa iklan, tanpa tracker, tanpa bloat Android.

## Fitur

- **`processVideoStatus`** — normalisasi video Status sesuai preset (resolusi, CRF,
  bitrate, fps, audio), opsional split 30/60/90 detik dan tonemap HDR→SDR.
- **`processPhotoStatus`** — foto Status sisi panjang ≤1920, JPEG kualitas tinggi/adaptif.
- **`createPhotoVideoStatus`** — foto/poster menjadi klip video Status (default 5 detik).
- **`createAudioVideoStatus`** — gambar + audio menjadi video Status dengan track audio.
- **`setVideoThumbnail`** — pasang gambar sampul sebagai frame awal video.
- CLI dan library export dalam satu file.
- Hanya memakai modul bawaan Node.js: `node:child_process`, `node:fs/promises`, `node:path`.

## Instalasi

Termux:

```bash
pkg update && pkg install ffmpeg
```

Debian/Ubuntu:

```bash
sudo apt update && sudo apt install ffmpeg
```

Lalu:

```bash
git clone https://github.com/ImKhinne/wa-hd-status-scraper.git
cd wa-hd-status-scraper
node --version   # butuh Node.js >= 18
```

Tidak ada dependency npm.

## Preset

| Parameter | `purestatus` (default) | `risingapps` |
|---|---|---|
| Resolusi | FHD sisi panjang 1920 (≈1080×1920) / HD 1280 | sisi pendek 720 |
| Codec | `libx264 -crf 23` | `libx264 -crf 21` |
| Maxrate | 3800k (FHD) / 1900k (HD) | 1440k |
| Bufsize | maxrate×1.5 | 1000k (≤5s) / 1450k |
| FPS | 29.97 | 30 |
| Audio | AAC 128k @44100 | AAC 65k @44100 |
| Warna | BT.709 + tonemap HDR opsional | — |
| Watermark | kanan bawah, 288 px (non-premium) | kanan bawah, 30% lebar |
| Split | 30/60 s | 30/60/90 s |
| Foto | sisi panjang ≤1920, JPEG q100 | ≤1920, JPEG q100→-6 (≤450 KB) |
| Foto→video | 5 s, crf 23, maxrate 1600k | 5 s, crf 21, maxrate 1440k |

Pilih preset dengan `--preset purestatus` atau `--preset risingapps` (default
`purestatus`).

## Pemakaian CLI

```bash
node wa-hd-status.js --help
```

### Video Status

```bash
node wa-hd-status.js video input.mp4
node wa-hd-status.js video input.mp4 --preset risingapps
node wa-hd-status.js video input.mp4 --quality hd --split 30
node wa-hd-status.js video input.mp4 --quality fhd --watermark logo.png
node wa-hd-status.js video input.mp4 --hdr --aspect fit
node wa-hd-status.js video panjang.mp4 --split 60
```

- `--quality fhd|hd` (PureStatus): FHD 1920 / HD 1280 sisi panjang.
- `--aspect 9:16|fit` (PureStatus): crop 9:16 (default) atau letterbox.
- `--hdr` (PureStatus): tonemap HDR → SDR BT.709.
- `--split` memecah video menjadi `<nama>-part01.mp4`, `<nama>-part02.mp4`, dst.
- Watermark ditempel di kanan bawah.

### Foto Status

```bash
node wa-hd-status.js photo foto.jpg
node wa-hd-status.js photo foto.jpg --preset risingapps --max-bytes 460800
node wa-hd-status.js photo foto.jpg --max-side 1920
```

PureStatus memakai satu kali pass kualitas 100. RisingApps menurunkan kualitas
`100 → 94 → 88 ...` sampai ukuran ≤ `max-bytes` (default 450 KB).

### Foto menjadi Video Status

```bash
node wa-hd-status.js photo-video poster.jpg
node wa-hd-status.js photo-video poster.jpg --watermark logo.png
node wa-hd-status.js photo-video poster.jpg --duration 5
```

### Gambar + Audio menjadi Video Status

```bash
node wa-hd-status.js audio-video poster.jpg lagu.mp3
node wa-hd-status.js audio-video poster.jpg lagu.mp3 --duration 15 --watermark logo.png
```

### Thumbnail Video

```bash
node wa-hd-status.js thumb video.mp4 cover.jpg --seconds 1
```

Gambar sampul disisipkan sebagai frame awal; audio asli digeser agar tetap sinkron.

## Pemakaian sebagai Module

```js
import {
  PRESETS,
  processVideoStatus,
  processPhotoStatus,
  createPhotoVideoStatus,
  createAudioVideoStatus,
  setVideoThumbnail,
} from './wa-hd-status.js';

const video = await processVideoStatus('input.mp4', {
  preset: 'purestatus',        // atau 'risingapps'
  quality: 'fhd',              // 'fhd' | 'hd'
  watermarkPath: 'logo.png',
  splitSeconds: 30,
  hdr: true,
});

const photo = await processPhotoStatus('foto.jpg', {
  preset: 'risingapps',
  maxBytes: 450 * 1024,
});

const story = await createPhotoVideoStatus('poster.jpg', { preset: 'purestatus' });

const withAudio = await createAudioVideoStatus('poster.jpg', 'lagu.mp3', {
  preset: 'purestatus',
  durationSeconds: 15,
});

const thumb = await setVideoThumbnail('video.mp4', 'cover.jpg', { thumbSeconds: 1 });
```

### Bot WhatsApp (contoh)

```js
import { processVideoStatus } from './wa-hd-status.js';

async function kirimStatusVideo(sock, chatId, filePath) {
  const result = await processVideoStatus(filePath, {
    preset: 'purestatus',
    splitSeconds: 30,
  });
  for (const segment of result.segments) {
    await sock.sendMessage(chatId, { video: { url: segment }, caption: 'HD Status' });
  }
}
```

## Parameter Encoding

Semua nilai ada di objek `PRESETS` pada `wa-hd-status.js`.

### PureStatus (default)

- target: FHD 1920 / HD 1280 sisi panjang
- `libx264 -crf 23`, maxrate 3800k/1900k, bufsize ×1.5
- `-r 29.97`, AAC 128k @44100
- tag BT.709, tonemap HDR `zscale` hable (opsional)
- watermark 288 px kanan bawah (non-premium)
- split 30/60 detik (two-step: stream-copy lalu re-encode)
- foto sisi panjang ≤1920 JPEG q100; foto→video 5 s crf23 maxrate1600k
- audio→WAV 48 kHz stereo, ekstrak audio `-vn`

### RisingApps

- sisi pendek 720 (`scale=720:-2` / `scale=-2:720`)
- `libx264 -crf 21`, maxrate 1440k, bufsize 1000k/1450k
- `-r 30`, AAC 65k @44100
- watermark 30% lebar kanan bawah
- split 30/60/90 detik
- foto 1920×1920, JPEG q100→-6 s.d. ≤450 KB; foto→video 5 s

## Struktur Repositori

```text
.
├── README.md
├── package.json
├── wa-hd-status.js
├── hasil-scrape-status-hd.md
├── hasil-scrape-purestatus.md
└── .gitignore
```

## Referensi Reverse Engineering

- [`hasil-scrape-purestatus.md`](./hasil-scrape-purestatus.md) — PureStatus v2026.20,
  tabel perbandingan vs RisingApps.
- [`hasil-scrape-status-hd.md`](./hasil-scrape-status-hd.md) — RisingApps v15.0.

## Catatan Hukum

- Reverse-engineering untuk interoperabilitas, edukasi, dan preservasi.
- Tidak ada APK, DEX, library native, atau aset berhak cipta di repo ini.
- Tidak berafiliasi dengan WhatsApp, Meta, atau pengembang aplikasi asli.
- Gunakan hanya pada media yang Anda miliki atau diizinkan.
