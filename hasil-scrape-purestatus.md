# Reverse-Engineering PureStatus v2026.20 (Premium) vs RisingApps HD Status

Analisis statis APK `PureStatus v2026.20 (Premium).apk`. Tidak ada file gambar yang
dibuka/dibaca; semua ekstraksi lewat `unzip`, Python (`androguard`), `strings`, dan
pembacaan dex/teks.

## 1. Identitas paket & bloatware

| Field | Nilai |
|---|---|
| packageName | `com.damtechdesigns.purepixel` |
| appName | PureStatus |
| versionName | `2026.20` |
| versionCode | `999999999` (penanda build mod/premium, bukan Play Store) |
| minSdk / targetSdk | 17 / 37 |
| Main activity | `com.damtechdesigns.purepixel.views.SplashView` |
| Signature | bukan signature Google Play (APK mod) |

SDK iklan / tracker / billing yang ikut ter-bundle:

| SDK | Bukti |
|---|---|
| AppLovin (ads + native crash reporter) | 327 class `com.applovin.*`, `libapplovin-native-crash-reporter.so` |
| Vungle / Liftoff | 465 class `com.vungle.*` |
| Facebook Audience Network | 142 class `com.facebook.*` |
| Google Mobile Ads (AdMob) | meta `com.google.android.gms.ads.APPLICATION_ID`, `com.google.android.gms.permission.AD_ID` |
| RevenueCat (billing/subscription) | 10 class `com.revenuecat.*`, `com.android.vending.BILLING` |
| Yandex Mobile Ads | `com.yandex.mobile.ads` (reflection) |
| RuStore Pay | class `RuStorePay`, `RuStorePayBridge` |
| Firebase / GMS | `com.google.firebase.*`, FCM permission |

`GlobalVariable.isPremium()` jadi saklar utama: bila `true`, watermark dihapus dan
fitur premium (FHD, tanpa watermark) aktif. Build "Premium" ini mem-patch flag tersebut.

## 2. Native library & dex

ABI tersedia: `arm64-v8a`, `armeabi-v7a`.

Native:

| Library | Fungsi |
|---|---|
| `libffmpegkit.so`, `libffmpegkit_abidetect.so` | FFmpegKit (orkestrasi ffmpeg) |
| `libavcodec/filter/format/util/device`, `libswscale`, `libswresample` | FFmpeg `n6.1`, GPL, `--enable-libx264` |
| `libface_detector_v2_jni.so` | Google ML Kit Face Detector V2 (`detectFaceCenters`) |
| `libapplovin-native-crash-reporter.so` | AppLovin crash reporter |
| `libandroidx.graphics.path.so`, `libdatastore_shared_counter.so` | AndroidX / DataStore |

Dex: `classes.dex`, `classes2.dex`, `classes3.dex`, `classes4.dex` (~29 MB total).
`classes2.dex` memuat seluruh pipeline video (FFmpeg + Media3). Kode tidak
di-obfuscate berat (nama class `com.damtechdesigns.purepixel.*` terbaca).

Mesin render ada dua jalur:
1. **FFmpegKit** — kompresi/render presisi penuh (CRF, tonemap, overlay, xfade).
2. **Media3 Transformer** — `downscaleTo1080pMedia3`, downscale HW cepat ke 1080p.

## 3. Pipeline video PureStatus

Sumber utama: `CompressView.compressHDClipInTwoSteps`,
`CompressView$compressClip$2$2`, `CompressView.downscaleTo1080pMedia3`.

**Dimensi target** (`CompressView.<init>`): `resolutionHD = 1920`,
`resolution = 1280`; `VideoQuality` enum `FHD` (default) dan `HD`.
FHD → sisi panjang 1920 (portrait ≈ 1080×1920), HD → sisi panjang 1280 (≈ 720×1280).

**Dua langkah (two-step):**

Langkah 1 — potong segmen via *stream copy* (tanpa re-encode), opsional tukar audio
ke musik pilihan:

```
ffmpeg -ss {musicOffset} -t {clipLenS} -i "{music}"
       -ss {videoStart}  -t {clipLenS} -i "{video}"
       -map 1:v:0 -map 0:a:0 -c copy -movflags +faststart -y "temp_bind_{uuid}.mp4"
```
Tanpa musik: `-map 0:v:0 -map 0:a?`. Panjang klip = `clipLength` = **30000 ms (S30)**
atau **60000 ms (S60)** (`switchTo30s` / `switchTo60s`).

Langkah 2 — re-encode + overlay + scaling ke dimensi target:

```
ffmpeg -i "temp.mp4" [ -i "watermark.png" ]
  -filter_complex "
     (HDR) [0:v]zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,
           tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,setsar=1[base];
     (SDR) [0:v]setsar=1[base];
     [base]scale={w}:{h}[fit];
     [fit]pad={ow}:{oh}:{x}:{y}:...;              # letterbox / center
     (sticker) [k:v]format=rgba,scale=iw*{s}:ih*{s}[rs]; ... overlay ...;
     (teks)    [t:v]format=rgba[ts]; ... overlay rotate ...;
     (non-premium) [wm:v]format=rgba,scale={wmW}:-1[wm];
                   [last][wm]overlay=W-w:H-h[vwm];
     [last]format=yuv420p[vout]"
  -map "[vout]" -map 0:a?
  -c:v libx264 -crf 23 -maxrate {1900|3800}k -bufsize {maxrate×1.5}k
  -r 29.97 -ar 44100 -b:a 128k -movflags +faststart -threads {nproc}
  -color_primaries bt709 -color_trc bt709 -colorspace bt709
  -y "out.mp4"
```

Rincian:
- `-crf 23` + `-maxrate` 3800 kbps (FHD) / 1900 kbps (HD). `-bufsize` mengikuti
  heuristik durasi/ukuran: `maxrate×0.5`, `×1/1.5`, `×1`, `×1.5` pada ambang
  6/11/16 s; untuk klip Status 30–60 s hasilnya `maxrate×1.5`.
- `-r 29.97` memaksa output NTSC; audio AAC 128k @44100.
- HDR diturunkan ke SDR dengan `zscale` + `tonemap=hable` lalu di-tag BT.709 — trik
  agar server WhatsApp tidak menurunkan ulang warna.
- `crop=trunc(iw/2)*2:trunc(ih/2)*2` & `pad` memastikan dimensi genap (valid H.264).
- Watermark pojok kanan bawah (`overlay=W-w:H-h`), hanya untuk non-premium.

**Jalur Media3 (downscale cepat):**
`Media3 Transformer`, mime `video/avc` (H.264), `VideoEncoderSettings` bitrate
**16 Mbps**, I-frame **2.0 s**, `Presentation.createForHeight(1080)` → tinggi 1080.
Output `downscaled_1080.mp4`.

**Aturan durasi Status:** 30 s atau 60 s (bukan 90 s). Tidak ada 90 s di enum
`SplitTime` (`S30`, `S60`).

**Trik bypass kompresi server WhatsApp:** kirim sudah pada resolusi/bitrate target
(FHD 1080p / HD 720p), CRF tinggi + bitrate cap, `yuv420p`, BT.709, `+faststart`,
tanpa HDR, dan potong ke 30/60 s agar tidak kena transcode ulang.

## 4. Pipeline foto PureStatus

- `compressClip$2`: decode `BitmapFactory`, rotasi EXIF (90/180/270), lalu
  `Bitmap.createScaledBitmap` sehingga **sisi panjang = min(1920, asli)** (tanpa
  upscale, jaga rasio), simpan JPEG **quality 100**.
- Tidak ada loop kompresi byte; "HD" dari batas 1920 + JPEG q100.
- Watermark `watermark.png` ditulis lewat Bitmap q100 (`getWatermarkPath`).
- Teks dirender ke Bitmap (`renderTextToBitmap`, PNG q100) untuk overlay.

**Foto → video Status** (`compressClip$2$2`): foto di-loop jadi klip **5 detik**:

```
filter (premium)  : loop=-1:1:0,trim=duration=5,crop=trunc(iw/2)*2:trunc(ih/2)*2
filter (non-prem) : [1][0]scale2ref=w=iw*{wmScale}:h=ow/mdar[logo][Video];
                    [Video][logo]overlay=W-w:H-h,loop=-1:1:0,trim=duration=5,crop=...
-c:v libx264 -crf 23 -maxrate 1600k -pix_fmt yuv420p
```

## 5. Fitur tambahan (audio & story)

- `PurePixelFunctionsKt.downloadAndConvertAudioToWav`:
  `ffmpeg -y -i "{in}" -ar 48000 -ac 2 "{out}.wav"` (PCM WAV stereo 48 kHz).
- `extractAudioFromVideo`: `ffmpeg -y -i "{video}" -vn -ar 48000 -ac 2 "{out}.wav"`.
- `copyAndConvertAudioUriToWav` → `convertAudioUriToWavBlocking` untuk `content://`.
- Audio yang sudah WAV dipakai sebagai musik story; saat render di-mux
  `-map {music}:a -c:a aac -b:a 128k -ar 44100`.
- `StoryViewModel.buildFFmpegCommand` merender multi-scene Ken Burns:
  - tiap scene `-loop 1 -t {sceneDur} -i '{photo}'`
  - `[...]scale=720:1280:...:increase,crop=720:1280,zoompan=z='...':x='...':y='...':d={frames}:s=720x1280:fps=30[vN];`
  - transisi `[vA][vB]xfade=transition={type}:duration={d}:offset={o}[vx];`
  - watermark story `scale=288:-1` + `overlay=W-w:H-h`
  - `-c:v libx264 -preset veryfast -crf 24 -pix_fmt yuv420p -movflags +faststart -r 30`
  - `detectFaceCenters` (ML Kit) memusatkan pan/zoom ke wajah.

## 6. Tabel perbandingan PureStatus vs RisingApps

| Aspek | PureStatus v2026.20 | RisingApps v15.0 |
|---|---|---|
| Package | `com.damtechdesigns.purepixel` | `com.risingapps.hdstatusuploader` |
| Versi | 2026.20 (code `999999999`, mod) | 15.0 |
| Mesin render | FFmpegKit (ffmpeg n6.1 GPL + libx264) + Media3 Transformer | FFmpegKit full GPL + Media3 Transformer 1.10.1 |
| Target resolusi | FHD sisi panjang 1920 (≈1080×1920), HD 1280 (≈720×1280) | Sisi pendek 720 (`scale=720:-2` / `scale=-2:720`) |
| Codec video | `libx264 -crf 23`, maxrate 3800k/1900k | `libx264 -crf 21`, maxrate 1440k |
| Bufsize | `maxrate×1.5` (heuristik 6/11/16 s) | 1000k (≤5 s) / 1450k (>5 s) |
| Frame rate | `-r 29.97` | `-r 30` |
| Pixel / warna | `yuv420p` + tag BT.709 | `yuv420p` |
| HDR | tonemap `zscale` hable → BT.709 | tidak ada |
| Audio | AAC 128k @44100 | AAC 65k @44100 |
| Watermark | pojok kanan bawah, lebar tetap 288 px (non-premium) | kanan bawah, 30% lebar video (`w=iw*0.3`) |
| Split durasi | 30 s / 60 s, two-step (stream-copy lalu re-encode) | 30/60/90 s |
| Foto | sisi panjang ≤1920, JPEG q100 | Luban 1920×1920, JPEG q100→(-6) |
| Foto→video | 5 s, crf 23, maxrate 1600k | 5 s, libx264 default |
| Audio→status | WAV 48k stereo + ekstrak audio `-vn` | tidak ada |
| Thumbnail | overlay teks/sticker + Media3 | compose thumbnail + mini video 30% (Media3) |
| Iklan/tracker | AppLovin, Vungle, Facebook AN, AdMob, Yandex, RevenueCat, RuStore | AdMob (GMS Ads) |

## 7. Pemetaan ke `wa-hd-status.js` (dual preset)

Preset `purestatus` (default): `-crf 23`, maxrate FHD 3800k / HD 1900k, bufsize
×1.5, `-r 29.97`, AAC 128k @44100, tag BT.709, tonemap HDR opsional, split 30/60,
foto q100 sisi ≤1920, foto→video 5 s crf23 1600k, audio→WAV 48k.

Preset `risingapps`: sisi pendek 720, `-crf 21`, maxrate 1440k, bufsize 1000k/1450k,
`-r 30`, AAC 65k @44100, split 30/60/90, foto loop q100→-6 ke ≤450 KB.

Semua parameter ada di objek `PRESETS` pada `wa-hd-status.js`; ganti `--preset`
untuk memilih resep.
