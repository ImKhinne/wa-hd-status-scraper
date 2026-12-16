# Laporan Reverse Engineering — Upload High Quality Status v15.0

## 0. Catatan sumber

File yang diminta `Upload High Quality Status_1.5.0.apks` **tidak ada**. Path yang benar di perangkat:

```
/storage/emulated/0/Project ngasal/Upload High Quality Status_15.0.apks   (27 MB)
```

Analisis dilakukan pada file tersebut. Tidak ada file gambar yang dibuka/dibaca; semua ekstraksi lewat `unzip`, Python (androguard), dan pembacaan dex/teks.

---

## 1. Identitas aplikasi

| Item | Nilai |
|---|---|
| packageName | `com.risingapps.hdstatusuploader` |
| App name | Upload High Quality Status |
| versionName | `15.0` |
| versionCode | `15` |
| minSdk | `32` (Android 12L) |
| targetSdk | `36` |
| Main activity | `...ui.activity.SplashActivity` |
| Bahasa | Kotlin/Java (R8/obfuscated), 34 class aplikasi asli |
| Iklan | Google Mobile Ads (AdMob) |
| AdMob App ID | `ca-app-pub-7664893030317051~3286326270` |

Permission utama: `INTERNET`, `ACCESS_NETWORK_STATE`, `READ_EXTERNAL_STORAGE`, `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`, `WAKE_LOCK`, `AD_ID`, `ACCESS_ADSERVICES_*`, `RECEIVE` (FCM), `BIND_GET_INSTALL_REFERRER_SERVICE`.

---

## 2. Struktur APK & library native

Isi `.apks` (3 split):

| File | Ukuran |
|---|---:|
| `base.apk` | 15.9 MB |
| `split_config.arm64_v8a.apk` | 36.3 MB |
| `split_config.xxhdpi.apk` | 90 KB |

- `classes*.dex`: **1 file** (`classes.dex`, 9.7 MB). Tidak ada dex tambahan.
- Native hanya di split arm64 (`unpacked/arm/lib/arm64-v8a/`), **tidak ada** `libmobileffmpeg.so`. Yang dipakai **FFmpegKit**:

| Library | Ukuran |
|---|---:|
| `libavcodec.so` | 15,348,752 |
| `libavfilter.so` | 10,417,168 |
| `libavformat.so` | 6,792,664 |
| `libavutil.so` | 495,992 |
| `libswscale.so` | 310,672 |
| `libswresample.so` | 216,248 |
| `libffmpegkit.so` | 469,144 |
| `libffmpegkit_abidetect.so` | 30,904 |
| `libc++_shared.so` | 1,304,848 |
| `libdatastore_shared_counter.so` | 7,112 |

Build string di `libavcodec.so` menunjukkan **ffmpeg-kit `full` GPL**, dengan `--enable-libx264`, `--enable-libfreetype`, `--enable-libass`, `--enable-libwebp`, `--enable-mediacodec`, `--enable-gpl`.

Library Java/Kotlin pendukung: FFmpegKit, **Luban** (kompresi foto), **Media3 Transformer 1.10.1** + `media3-muxer`, ExoPlayer 2.19.1 (dipakai ads), Glide, Lottie, Firebase (Analytics, Crashlytics, Messaging, Installations, Sessions), Google Play Core (in-app update), WorkManager.

---

## 3. Obfuscation & cara string dibaca

Hampir semua string command FFmpeg dienkripsi. Pemanggilan berbentuk:

```smali
const-wide v1, <64-bit-key>
invoke-static {v1,v2}, Lcj3;->n(J)Ljava/lang/String;
```

Dekripsi (`Lcj3;->n(J)`):

1. Ambil 32-bit bawah key, campur dengan dua konstanta 64-bit:
   `7109453100751455733` dan `-3808689974395783757`, lalu `>>> 32`.
2. Masukkan ke PRNG 16-bit `Lja1;->r(J)` (xorshift/rotate) dua kali.
3. Indeks awal = `key_high32 ^ bits32..47(rand1) ^ bits16..31(rand2)`.
4. Ambil karakter dari charset di `Cj3.B[0]` (string index **45279**, 5282 karakter full-width/PUA) dengan pembagi tetap **8191**.
5. Panjang = 16-bit dari hasil XOR state; tiap karakter di-XOR lagi dengan state PRNG.

Contoh hasil dekripsi (bukti):

```
9147082355236230866 -> "-i"
9147082445430544082 -> "-ss"
9147082174847604434 -> "-filter_complex"
9147081719581071058 -> "scale=-2:720"
9147088698902927058 -> "[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][Video];[Video][logo]overlay=W-w:H-h,loop=-1:1:0,trim=duration=5,crop=trunc(iw/2)*2:trunc(ih/2)*2"
```

String non-enkripsi yang penting: `WhatsApp/Media/.Statuses`, `%3AAndroid%2Fmedia%2Fcom.whatsapp%2FWhatsApp%2FMedia%2F.Statuses`, `com.whatsapp`, `com.whatsapp.w4b`, `luban_disk_cache`.

---

## 4. Resep HD Video Status

Sumber: `ConvertingVideoActivity.q(...)` dan `ConvertStatusThumbnailActivity.q(...)` (dua-duanya membangun argumen yang sama), dieksekusi lewat `Ll90;->k([Ljava/lang/String;)` (FFmpegKit).

### 4.1 Urutan argumen asli

1. `-ss <mulai_detik>` (arg long ms / 1000, format `%.2f`, diletakkan **sebelum** `-i`)
2. `-i <video_sumber>`
3. `-i <file_logo/watermark.png>`
4. Mode watermark (`VideoConvertModel.D == true`):
   - `-filter_complex`
   - Landscape: `[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][video];[video][logo]overlay=W-w:H-h,scale=-2:720`
   - Portrait: `[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][video];[video][logo]overlay=W-w:H-h,scale=720:-2`
5. Mode tanpa watermark (`D == false`):
   - `-filter:v`
   - Landscape: `scale=-2:720`
   - Portrait: `scale=720:-2`
6. `-c:v libx264`
7. `-maxrate 1440k`
8. `-r 30`
9. `-ar 44.1k`
10. `-b:a 65k`
11. `-crf 21`
12. `-bufsize 1000k` bila durasi ≤ 5000 ms, **selain itu** `1450k`
13. `-t <durasi_detik>` (`%.2f`)
14. `-max_muxing_queue_size 9999`
15. `output/<currentTimeMillis>.mp4`

### 4.2 Keputusan orientasi

Dari bytecode: `if (width < height) → portrait`, maka:

| Orientasi | Filter skala | Output |
|---|---|---|
| Portrait (`w < h`) | `scale=720:-2` | lebar 720, tinggi otomatis |
| Landscape (`w >= h`) | `scale=-2:720` | tinggi 720, lebar otomatis |

Jadi patokannya **sisi pendek = 720 px**.

### 4.3 Perintah mentah (mode watermark, landscape)

```bash
ffmpeg -ss 1.00 -i input.mp4 -i logo.png \
  -filter_complex "[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][video];[video][logo]overlay=W-w:H-h,scale=-2:720" \
  -c:v libx264 -maxrate 1440k -r 30 -ar 44.1k -b:a 65k -crf 21 \
  -bufsize 1000k -t 15.00 -max_muxing_queue_size 9999 output.mp4
```

Catatan: aplikasi **tidak** menulis `-c:a aac`; codec audio diserahkan ke default FFmpeg untuk MP4 (AAC). Skrip bersih menambahkannya eksplisit.

### 4.4 Split durasi

`ConvertStatusThumbnailActivity` membaca preferensi `splitDurationNew` (SharedPreferences `com.risingapps.hdstatusuploader`) dan memakai batas:

```
29950 ms  (29,95 s)
59950 ms  (59,95 s)
89950 ms  (89,95 s)
```

Video yang lebih panjang dipotong per segmen (`Lv30.m`) lalu tiap segmen dijalankan dengan resep yang sama. Ini untuk batas durasi Status WhatsApp.

### 4.5 Watermark

- Input kedua = `Watermark70.png` (resource `0x7f0801d6` = `watermark`) atau file custom.
- Filter `scale2ref` mengecilkan logo ke **30% lebar video** (`w=iw*0.3`), rasio asli (`h=ow/mdar`), lalu `overlay=W-w:H-h` = pojok kanan bawah.
- Model `VideoConvertModel`: `B` = path video, `C` = path output, `D` = boolean watermark, `E` = path logo.

---

## 5. Resep HD Photo Status

Sumber: `ConvertingPhotoActivity.onCreate(...)` + library **Luban** (`Lpg0`, config `Lmi3`).

### 5.1 Konfigurasi Luban yang dipasang aplikasi

| Field config | Nilai | Arti |
|---|---|---|
| `mi3.f` | `Bitmap.CompressFormat.JPEG` | output JPEG |
| `mi3.b` | `context.getCacheDir()/luban_disk_cache` | folder output |
| `mi3.c` | `1920` | max width |
| `mi3.d` | `1920` | max height |
| `mi3.e` | `4` | tipe load (list File) |

### 5.2 Algoritma kompresi (`Lpg0.e`)

1. `BitmapFactory.Options.inJustDecodeBounds = true` → baca `outWidth/outHeight`.
2. Hitung `inSampleSize` (pangkat 2) sampai `width/inSample <= maxW` dan `height/inSample <= maxH`.
3. Decode ulang, lalu `Matrix.postRotate(exifRotation)` (EXIF 90/180/270).
4. `Bitmap.createBitmap(...)`.
5. `Bitmap.compress(JPEG, quality, ByteArrayOutputStream)` dengan **quality awal 100**.
6. Jika `size/1024 > targetKB` dan `quality > 6` → `quality -= 6`, ulangi compress (100, 94, 88, ... minimal 6).
7. Tulis ke folder `luban_disk_cache`; hasil dipakai untuk share ke WhatsApp.

Tidak ada resize ke 1080/720 dan tidak ada filter sharpen. Kunci “HD”-nya: **batas 1920×1920 + JPEG kualitas tinggi adaptif**, bukan upscale.

### 5.3 Padanan ffmpeg

```bash
ffmpeg -i foto.jpg \
  -vf "scale='if(gt(iw,ih),min(iw,1920),-2)':'if(gt(iw,ih),-2,min(ih,1920))':flags=lanczos" \
  -q:v 2 -frames:v 1 -update 1 foto-hd.jpg
```

`-q:v 2` ≈ kualitas 95; naikkan angka `q:v` bila ingin file lebih kecil (mirip loop quality Luban).

---

## 6. Photo Creation, Custom Thumbnail, Status Saver

### 6.1 Photo Creation (foto → video 5 detik)

Sumber: `ConvertingPhotoActivity` → `Lot.m`.

1. Decode foto, rotasi EXIF (90/180/270), rotasi manual `PhotoConvertModel.D` (float derajat) di sekitar pusat, flip H/V dari flag `F`/`G`.
2. Simpan lossless ke `filesDir/temp.png` (`PNG`, quality 100).
3. Watermark dari `filesDir/Watermark70.png` (resource `watermark`, id `2131231190`), di-generate bila belum ada.
4. Output ke `getExternalMediaDirs()[0]/Photos/<timestamp>.mp4`.
5. Filter:

```text
# dengan watermark (PhotoConvertModel.E == true)
-filter_complex "[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][Video];[Video][logo]overlay=W-w:H-h,loop=-1:1:0,trim=duration=5,crop=trunc(iw/2)*2:trunc(ih/2)*2"

# tanpa watermark
-filter:v "loop=-1:1:0,trim=duration=5,crop=trunc(iw/2)*2:trunc(ih/2)*2"
```

Lalu `-pix_fmt yuv420p -c:v libx264` (tanpa CRF/bitrate eksplisit → default libx264). `crop=trunc(iw/2)*2:trunc(ih/2)*2` memastikan dimensi genap agar H.264 valid.

### 6.2 Change Status Thumbnail

Activity terkait: `ChangeStatusThumbnailActivity`, `ConvertStatusThumbnailActivity`, `StatusThumbnailVideoListPreviewActivity`.

- Input pertama = gambar thumbnail custom, input kedua = video.
- Filter `[1][0]scale2ref...` mengecilkan **video** ke 30% lebar gambar, lalu `overlay=W-w:H-h` menempelkannya di pojok kanan bawah gambar thumbnail.
- Setelah itu `scale=-2:720` / `scale=720:-2`, `-c:v libx264`, `-maxrate 1440k`, `-r 30`, `-ar 44.1k`, `-b:a 65k`, `-crf 21`, `-bufsize 1000k/1450k`, `-max_muxing_queue_size 9999`.
- Untuk komposisi/export thumbnail juga dipakai **Media3 Transformer 1.10.1** (`Transformer started — composing thumbnail + video`, `Export complete`, file `thumb_temp.jpg`, `smart_thumb_*.mp4`, `CustomStatusThumbnail_*`).

### 6.3 Status Saver

Sumber: `Lkt.m`, `Lyb2.onClick`, `Lm63`, `Ljc2.onClick`.

- Query MediaStore WhatsApp lebih dulu (via `Luo.I(Context, uri)` dan path dari `Lu43.v()`).
- Fallback langsung:

```java
new File(Environment.getExternalStorageDirectory(), "WhatsApp/Media/.Statuses")
```

- Filter file berdasarkan ekstensi (`.jpg/.jpeg/.png` dan `.mp4`), urut berdasarkan waktu.
- Deteksi WhatsApp vs WhatsApp Business: `com.whatsapp` dan `com.whatsapp.w4b`.
- SAF picker membuka tree URI awal:
  `content://com.android.externalstorage.documents/root/...%3AAndroid%2Fmedia%2Fcom.whatsapp%2FWhatsApp%2FMedia%2F.Statuses`
- Share/save memakai `FileProvider` (`com.risingapps.hdstatusuploader.provider`) dan intent `ACTION_SEND`/`ACTION_SEND_MULTIPLE` dengan package `com.whatsapp` atau `com.whatsapp.w4b`.

---

## 7. Kenapa parameter ini menghindari kompresi agresif WhatsApp

Ini bukan “bypass total”, tapi **menahan media di bawah ambang re-encode** WhatsApp:

1. **Resolusi**: sisi pendek 720 px (portrait 720×1280, landscape 1280×720). WhatsApp umumnya hanya menurunkan video di atas 720p; mengirim sudah 720p membuat server tidak perlu mengecilkan lagi.
2. **Bitrate**: `-maxrate 1440k` + `-bufsize 1000–1450k` + `-crf 21` membatasi puncak bitrate sekitar 1,4 Mbps. Video 720p pada bitrate ini masih tajam tetapi tidak memicu transcode berat.
3. **Frame rate 30** dan **audio 44,1 kHz / 65 kbps** menjaga total bitrate tetap rendah.
4. **H.264 + yuv420p** adalah format yang paling kompatibel; WhatsApp tidak perlu mengonversi codec/pixel format.
5. **`-max_muxing_queue_size 9999`** mencegah muxer gagal pada segmen panjang.
6. **Split 30/60/90 detik** menghindari batas durasi Status.
7. **Foto**: maksimal 1920×1920, JPEG kualitas tinggi (mulai 100, turun 6 per iterasi hanya bila ukuran melebihi target). WhatsApp tidak perlu mengompres ulang foto yang sudah 1920px dan tidak memiliki alpha/metadata aneh.
8. **Custom thumbnail**: thumbnail dibuat sendiri (gambar + mini video 30%), bukan thumbnail hasil generate WhatsApp yang biasanya blur.

Semua keputusan di atas adalah heuristik; hasil akhir tetap bergantung versi WhatsApp/server.

---

## 8. SDK iklan/tracker yang perlu dibuang

Terdeteksi di dex/manifest:

| SDK | Bukti |
|---|---|
| Google Mobile Ads (AdMob) | `com.google.android.gms.ads.*`, `MobileAdsInitProvider`, `AdActivity`, `AdService`, meta `com.google.android.gms.ads.APPLICATION_ID` |
| Firebase Analytics | `firebase-analytics*.properties`, `FirebaseAnalyticsLegacyRegistrar` |
| Firebase Crashlytics | `FirebaseCrashlyticsKtxRegistrar`, `CrashlyticsRegistrar` |
| Firebase Messaging (FCM) | `MyFirebaseMessagingService`, `FirebaseMessagingService` |
| Firebase Installations/Sessions/Datatransport | registrar + service terkait |
| Google Play Core / in-app update | `app-update*.properties`, `PlayCoreDialogWrapperActivity`, `HsdpShimActivity` |
| Google Ads measurement/attribution | permission `ACCESS_ADSERVICES_*`, `AD_ID`, `BIND_GET_INSTALL_REFERRER_SERVICE` |

Tidak ditemukan SDK AppLovin/Unity/IronSource/Facebook/Vungle/Pangle/Mintegral/StartApp/AppsFlyer/Adjust/OneSignal.

Untuk build bersih: hapus dependency GMS Ads, Firebase (kecuali memang butuh FCM), Play Core, dan permission iklan; pertahankan FFmpegKit/Media3/Luban atau ganti Luban dengan ffmpeg.

---

## 9. Skrip bersih siap pakai

Lokasi: `/storage/emulated/0/Project ngasal/wa-hd-status.sh`

Fitur:

```bash
./wa-hd-status.sh video IN OUT [WATERMARK_PNG|-] [START_SEC] [DUR_SEC]
./wa-hd-status.sh photo IN OUT
./wa-hd-status.sh photo-video IN_IMAGE OUT_MP4 [WATERMARK_PNG|-]
./wa-hd-status.sh thumb IN_VIDEO OUT_JPG [DETIK]
```

Contoh:

```bash
./wa-hd-status.sh video in.mp4 out.mp4
./wa-hd-status.sh video in.mp4 out.mp4 logo.png 2.5 14
./wa-hd-status.sh photo in.jpg out.jpg
./wa-hd-status.sh photo-video foto.jpg story.mp4 logo.png
./wa-hd-status.sh thumb in.mp4 cover.jpg 1.5
```

Skrip memakai `ffprobe` untuk menentukan orientasi dan durasi, lalu memilih `scale=720:-2` / `scale=-2:720` otomatis. Tidak ada iklan, tracker, atau dependensi Android.

Hasil uji lokal (ffmpeg Termux):

| Uji | Hasil |
|---|---|
| Video portrait 1080×1920 + watermark, 5 s | 720×1280, 5,00 s, H.264 High, ±1,35 Mbps, AAC 65k |
| Video landscape 1920×1080 tanpa watermark, 4 s | 1280×720, ±1,40 Mbps |
| Foto 3000×2000 | 1920×1280 JPEG |
| Photo-video 3000×2000 + watermark | 1920×1280, 5,00 s |
| Thumbnail video portrait | 720×1280 JPEG |

---

## 10. Bukti class/metode

| Class / metode | Isi |
|---|---|
| `ConvertingVideoActivity.q` | `-ss`, `-i`, `-filter_complex`, `scale=-2:720`, `scale=720:-2`, `-c:v libx264`, `-maxrate 1440k`, `-r 30`, `-ar 44.1k`, `-b:a 65k`, `-crf 21`, `-bufsize`, `1000k/1450k`, `-t`, `-max_muxing_queue_size 9999` |
| `ConvertStatusThumbnailActivity.q` | command yang sama + split 29950/59950/89950 ms |
| `Ls30.m`, `Lv30.m` | command yang sama untuk custom thumbnail/split video, output `CustomStatusThumbnail_`, `Videos_` |
| `ConvertingPhotoActivity.onCreate` | config Luban: `luban_disk_cache`, JPEG, 1920×1920 |
| `Lpg0.e` | decode bounds, inSampleSize, rotate EXIF, compress quality 100 → −6 |
| `Lot.m` | foto → `temp.png` PNG q100 → video 5 s + overlay watermark + `-pix_fmt yuv420p -c:v libx264` |
| `Lkt.m` | `Environment.getExternalStorageDirectory()/WhatsApp/Media/.Statuses` |
| `Lyb2.onClick` | SAF tree URI `.Statuses` |
| `Lcj3.n` / `Lja1.r` | dekripsi string terenkripsi |
| `Ll90.k` | eksekusi FFmpegKit |
| `Lmi3`, `Lpg0` | Luban (kompresi foto) |
| `Lth1`, `Ltz`, `Lzg3` | Media3 Transformer / export video |
