# WA HD Status Scraper & Clean Pipeline

Repositori ini berisi hasil reverse-engineering aplikasi **Upload High Quality Status v15.0** (`com.risingapps.hdstatusuploader`) dan implementasi ulang pipeline encoding-nya memakai **FFmpeg CLI murni** — tanpa iklan, tracker, Firebase, Google Play Core, atau bloat Android.

Tujuan: menghasilkan video/foto Status WhatsApp yang tetap tajam dengan menahan parameter di bawah ambang re-encode agresif WhatsApp.

## Arsitektur

Aplikasi asli memakai:

- **FFmpegKit `full` GPL** di dalam APK (`libavcodec`, `libavfilter`, `libavformat`, `libx264`, dll).
- **Luban** untuk kompresi foto (JPEG maksimal 1920×1920, kualitas adaptif).
- **Media3 Transformer 1.10.1** untuk komposisi/export video thumbnail.
- Google Mobile Ads, Firebase Analytics/Crashlytics/Messaging, dan Play Core yang tidak diperlukan untuk fungsi inti.

Repositori ini membuang seluruh lapisan Android/iklan tersebut dan mempertahankan resep encoding-nya dalam satu skrip shell: `wa-hd-status.sh`.

## Instalasi

### Termux

```bash
pkg update
pkg install ffmpeg
```

### Debian/Ubuntu

```bash
sudo apt update
sudo apt install ffmpeg
```

Pastikan `ffmpeg` dan `ffprobe` tersedia:

```bash
ffmpeg -version
ffprobe -version
```

## Penggunaan

```bash
chmod +x wa-hd-status.sh
./wa-hd-status.sh <subcommand> ...
```

### 1. `video` — HD Video Status

```bash
./wa-hd-status.sh video IN.mp4 OUT.mp4 [WATERMARK_PNG|-] [START_SEC] [DUR_SEC]
```

Contoh:

```bash
./wa-hd-status.sh video input.mp4 hasil.mp4
./wa-hd-status.sh video input.mp4 hasil.mp4 logo.png 2.5 14
```

- Tanpa watermark: gunakan `-` pada argumen watermark.
- `START_SEC` dan `DUR_SEC` opsional; default mulai `0` dan durasi mengikuti video.
- Orientasi dideteksi otomatis: portrait → `scale=720:-2`, landscape → `scale=-2:720`.
- Watermark ditempel di pojok kanan bawah, diskalakan ke 30% lebar video.

### 2. `photo` — HD Photo Status

```bash
./wa-hd-status.sh photo IN.jpg OUT.jpg
```

Contoh:

```bash
./wa-hd-status.sh photo foto.jpg foto-hd.jpg
```

- Resize maksimal 1920×1920 tanpa upscale.
- JPEG kualitas tinggi (`-q:v 2`).
- Tidak menambah metadata/alpha yang memicu rekompresi.

### 3. `photo-video` — Photo Creation

```bash
./wa-hd-status.sh photo-video IN_IMAGE OUT.mp4 [WATERMARK_PNG|-]
```

Contoh:

```bash
./wa-hd-status.sh photo-video foto.jpg story.mp4
./wa-hd-status.sh photo-video foto.jpg story.mp4 logo.png
```

- Foto dijadikan video 5 detik.
- Watermark opsional dengan overlay 30% lebar di kanan bawah.
- Dimensi dibuat genap (`crop=trunc(iw/2)*2:trunc(ih/2)*2`) agar H.264 valid.

### 4. `thumb` — Thumbnail Video

```bash
./wa-hd-status.sh thumb IN.mp4 OUT.jpg [DETIK]
```

Contoh:

```bash
./wa-hd-status.sh thumb input.mp4 cover.jpg 1.5
```

- Mengambil satu frame pada detik tertentu.
- Sisi pendek diskalakan ke 720 px.
- Output JPEG kualitas tinggi.

## Ringkasan Parameter Encoding

### Video HD

| Parameter | Nilai |
|---|---|
| Resolusi | sisi pendek 720 px |
| Codec video | `libx264` |
| CRF | `21` |
| Maxrate | `1440k` |
| Bufsize | `1000k` (durasi ≤ 5 dtk), `1450k` (> 5 dtk) |
| Frame rate | `30` |
| Audio | AAC, `44100 Hz`, `65k` |
| Pixel format | `yuv420p` |
| Muxer | `-max_muxing_queue_size 9999` |
| Fast start | `-movflags +faststart` |

Split durasi yang dipakai aplikasi asli: **30 / 60 / 90 detik** (29,95 / 59,95 / 89,95 dtk). Untuk video panjang, potong per segmen lalu encode tiap segmen.

### Foto HD

| Parameter | Nilai |
|---|---|
| Ukuran maksimal | 1920×1920 |
| Format | JPEG |
| Kualitas | tinggi, adaptif (Luban: mulai 100, turun 6 bila perlu) |
| Upscale | tidak |

## Kenapa Parameter Ini Dipakai

- 720p pada sisi pendek dan bitrate puncak ±1,4 Mbps umumnya tidak memicu transcode berat di WhatsApp.
- H.264 + `yuv420p` + AAC adalah kombinasi paling kompatibel.
- Foto 1920 px dengan kualitas tinggi mengurangi kebutuhan kompresi ulang.
- `faststart` mempercepat pemutaran tanpa perlu unduh penuh.
- Ini bukan jaminan “bypass total”; hasil akhir tetap bergantung versi WhatsApp/server.

## Struktur Repositori

```text
.
├── README.md
├── hasil-scrape-status-hd.md   # laporan teknis reverse-engineering
├── wa-hd-status.sh             # pipeline FFmpeg bersih
└── .gitignore
```

## Catatan Hukum & Etika

- Reverse-engineering dilakukan untuk interoperabilitas, edukasi, dan preservasi.
- Repositori ini tidak mendistribusikan APK, DEX, library native, atau aset berhak cipta.
- Gunakan hanya pada media yang Anda miliki/diizinkan.
- Proyek ini tidak berafiliasi dengan WhatsApp, Meta, atau pengembang aplikasi asli.
