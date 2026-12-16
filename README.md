# WA HD Status Scraper

Modul JavaScript/Node.js dan catatan reverse-engineering untuk pipeline **HD WhatsApp Status**, dibangun ulang dari aplikasi **Upload High Quality Status v15.0** (`com.risingapps.hdstatusuploader`).

Fokus proyek: FFmpeg bersih, tanpa iklan, tanpa tracker, tanpa bloat Android.

## Fitur

- **`processVideoStatus`** — video Status ke 720p sisi pendek, H.264, VBV capped, opsional split 30/60/90 detik.
- **`processPhotoStatus`** — foto Status maksimal 1920×1920, JPEG kualitas adaptif sampai di bawah batas ukuran.
- **`createPhotoVideoStatus`** — foto/poster menjadi klip video 720p (default 10 detik).
- **`setVideoThumbnail`** — pasang gambar sampul sebagai frame awal video.
- CLI dan library export dalam satu file.
- Hanya memakai modul bawaan Node.js: `node:child_process`, `node:fs/promises`, `node:path`.

## Instalasi

### 1. FFmpeg

Termux:

```bash
pkg update
pkg install ffmpeg
```

Linux Debian/Ubuntu:

```bash
sudo apt update
sudo apt install ffmpeg
```

Pastikan `ffmpeg` dan `ffprobe` tersedia:

```bash
ffmpeg -version
ffprobe -version
```

### 2. Modul

```bash
git clone https://github.com/ImKhinne/wa-hd-status-scraper.git
cd wa-hd-status-scraper
node --version   # butuh Node.js >= 18
```

Tidak ada dependency npm yang perlu diinstal.

## Pemakaian CLI

```bash
node wa-hd-status.js --help
```

### Video Status

```bash
node wa-hd-status.js video input.mp4
node wa-hd-status.js video input.mp4 --output hasil.mp4
node wa-hd-status.js video input.mp4 --watermark logo.png
node wa-hd-status.js video input.mp4 --start 2.5 --duration 14
node wa-hd-status.js video panjang.mp4 --split 30
```

- `--split 30|60|90` memecah video panjang menjadi beberapa MP4.
- Hasil split: `<nama>-part01.mp4`, `<nama>-part02.mp4`, dst.
- Watermark diskalakan ke 30% lebar video dan ditempel di kanan bawah.

### Foto Status

```bash
node wa-hd-status.js photo foto.jpg
node wa-hd-status.js photo foto.jpg --output foto-hd.jpg
node wa-hd-status.js photo foto.jpg --max-bytes 460800
```

Loop kualitas: `100 → 94 → 88 → 82 → ...` sampai ukuran file ≤ `maxBytes` (default 450 KB).

### Foto menjadi Video Status

```bash
node wa-hd-status.js photo-video poster.jpg
node wa-hd-status.js photo-video poster.jpg --duration 10
node wa-hd-status.js photo-video poster.jpg --watermark logo.png
```

### Thumbnail Video

```bash
node wa-hd-status.js thumb video.mp4 cover.jpg
node wa-hd-status.js thumb video.mp4 cover.jpg --seconds 1
```

Gambar sampul disisipkan sebagai frame awal, lalu video asli menyusul. Audio asli digeser agar tetap sinkron.

## Pemakaian sebagai Module

### Backend Node.js

```js
import {
  processVideoStatus,
  processPhotoStatus,
  createPhotoVideoStatus,
  setVideoThumbnail,
} from './wa-hd-status.js';

const video = await processVideoStatus('input.mp4', {
  outputPath: 'output.mp4',
  watermarkPath: 'logo.png',
  splitSeconds: 30,
});

console.log(video.outputPath);
console.log(video.segments);

const photo = await processPhotoStatus('foto.jpg', {
  maxBytes: 450 * 1024,
});

console.log(photo.finalQuality, photo.sizeBytes);

const story = await createPhotoVideoStatus('poster.jpg', {
  durationSeconds: 10,
});

const thumb = await setVideoThumbnail('video.mp4', 'cover.jpg', {
  thumbSeconds: 1,
});
```

### Bot WhatsApp (contoh)

```js
import { processVideoStatus } from './wa-hd-status.js';

async function kirimStatusVideo(sock, chatId, filePath) {
  const result = await processVideoStatus(filePath, { splitSeconds: 30 });

  for (const segment of result.segments) {
    await sock.sendMessage(chatId, {
      video: { url: segment },
      caption: 'HD Status',
    });
  }
}
```

## Parameter Encoding

### Video

| Parameter | Nilai |
|---|---|
| Resolusi | sisi pendek 720 px |
| Codec | `libx264` |
| CRF | `28` |
| Maxrate | `1440k` |
| Bufsize | `1000k` (≤ 5 dtk) / `1450k` (> 5 dtk) |
| FPS | `30` |
| Audio | AAC, `44100 Hz`, `128k` |
| Pixel format | `yuv420p` |
| Fast start | `-movflags +faststart` |
| Muxer | `-max_muxing_queue_size 9999` |

Split durasi: **30 / 60 / 90 detik**, mengikuti batas Status WhatsApp yang dipakai aplikasi asli (29,95 / 59,95 / 89,95 dtk).

### Foto

| Parameter | Nilai |
|---|---|
| Ukuran maksimal | 1920×1920 |
| Upscale | tidak |
| Format | JPEG |
| Kualitas | adaptif 100, 94, 88, ... |
| Target ukuran | 450 KB (`450 * 1024` bytes) |

### Foto → Video

| Parameter | Nilai |
|---|---|
| Durasi default | 10 detik |
| FPS | 30 |
| Resolusi | 720p sisi pendek |
| Pixel format | `yuv420p` |
| VBV | `maxrate 1440k`, bufsize 1000k/1450k |

## Struktur Repositori

```text
.
├── README.md
├── package.json
├── wa-hd-status.js
├── hasil-scrape-status-hd.md
└── .gitignore
```

## Referensi Reverse Engineering

Lihat [`hasil-scrape-status-hd.md`](./hasil-scrape-status-hd.md) untuk:

- identitas package, SDK, dan iklan;
- daftar library native FFmpegKit;
- cara dekripsi string command;
- resep asli video/foto/thumbnail dari dex;
- penjelasan mengapa parameter tersebut menghindari kompresi agresif WhatsApp.

Nilai asli yang tercatat di laporan (CRF 21, audio 65k, foto quality adaptif, klip foto 5 detik) tetap tersedia sebagai referensi. Modul Node.js ini memakai default konservatif sendiri (CRF 28, audio 128k, target foto 450 KB, klip foto 10 detik) dan semua parameter utama dapat diubah lewat opsi fungsi.

## Catatan Hukum

- Reverse-engineering untuk interoperabilitas, edukasi, dan preservasi.
- Tidak ada APK, DEX, library native, atau aset berhak cipta yang didistribusikan di repo ini.
- Tidak berafiliasi dengan WhatsApp, Meta, atau pengembang aplikasi asli.
- Gunakan hanya pada media yang Anda miliki atau diizinkan.
