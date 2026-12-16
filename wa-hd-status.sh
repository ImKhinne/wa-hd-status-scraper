#!/usr/bin/env bash
# wa-hd-status.sh - resep bersih HD Status WhatsApp (tanpa iklan/bloat)
# Dibangun dari hasil reverse APK com.risingapps.hdstatusuploader v15.0
# Butuh: ffmpeg + ffprobe (Termux: pkg install ffmpeg)
set -euo pipefail

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
command -v ffmpeg  >/dev/null || die "ffmpeg tidak ditemukan (pkg install ffmpeg)"
command -v ffprobe >/dev/null || die "ffprobe tidak ditemukan"

probe_wh()  { ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=s=x:p=0 "$1"; }
probe_dur() { ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$1" 2>/dev/null || echo 0; }

# HD Video Status: 720p sisi pendek, H.264 CRF21 maxrate 1440k, AAC 65k
# pakai: hd_video IN OUT [WATERMARK_PNG|-] [START_SEC] [DUR_SEC]
hd_video() {
  local in=$1 out=$2 wm=${3:--} start=${4:-0} dur=${5:-}
  [[ -f $in ]] || die "input tidak ada: $in"
  local wh w h; wh=$(probe_wh "$in"); w=${wh%x*}; h=${wh#*x}
  [[ -n ${dur:-} ]] || dur=$(probe_dur "$in")
  local bs=1000k
  awk -v d="$dur" 'BEGIN{exit !(d>5)}' && bs=1450k
  local scale
  if (( w < h )); then scale=720:-2; else scale=-2:720; fi   # portrait: lebar 720, landscape: tinggi 720
  local -a pre
  if [[ -n $wm && $wm != - ]]; then
    [[ -f $wm ]] || die "watermark tidak ada: $wm"
    pre=(-ss "$start" -i "$in" -i "$wm" -filter_complex \
      "[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][video];[video][logo]overlay=W-w:H-h,scale=$scale")
  else
    pre=(-ss "$start" -i "$in" -vf "scale=$scale")
  fi
  ffmpeg -hide_banner -y "${pre[@]}" \
    -c:v libx264 -crf 21 -maxrate 1440k -bufsize "$bs" -r 30 -pix_fmt yuv420p \
    -c:a aac -ar 44100 -b:a 65k -max_muxing_queue_size 9999 \
    -t "$dur" -movflags +faststart "$out"
}

# HD Photo Status: maks 1920x1920, JPEG kualitas tinggi (Luban: quality 100 turun -6 bila perlu)
# pakai: hd_photo IN OUT
hd_photo() {
  local in=$1 out=$2
  [[ -f $in ]] || die "input tidak ada: $in"
  ffmpeg -hide_banner -y -i "$in" \
    -vf "scale='if(gt(iw,ih),min(iw,1920),-2)':'if(gt(iw,ih),-2,min(ih,1920))':flags=lanczos" \
    -q:v 2 -frames:v 1 -update 1 "$out"
}

# Photo Creation: foto -> video 5 detik + watermark opsional (resep asli app)
# pakai: hd_photo_video IN_IMAGE OUT_MP4 [WATERMARK_PNG|-]
hd_photo_video() {
  local in=$1 out=$2 wm=${3:--}
  [[ -f $in ]] || die "input tidak ada: $in"
  local fit="scale='if(gt(iw,ih),min(iw,1920),-2)':'if(gt(iw,ih),-2,min(ih,1920))'"
  local leaf="$fit,loop=-1:1:0,trim=duration=5,crop=trunc(iw/2)*2:trunc(ih/2)*2"
  local -a pre
  if [[ -n $wm && $wm != - ]]; then
    [[ -f $wm ]] || die "watermark tidak ada: $wm"
    pre=(-i "$in" -i "$wm" -filter_complex \
      "[1][0]scale2ref=w=iw*0.3:h=ow/mdar[logo][Video];[Video][logo]overlay=W-w:H-h,$leaf")
  else
    pre=(-i "$in" -vf "$leaf")
  fi
  ffmpeg -hide_banner -y "${pre[@]}" \
    -pix_fmt yuv420p -c:v libx264 -r 30 -an -movflags +faststart "$out"
}

# Thumbnail video: frame pada detik tertentu, 720p sisi pendek
# pakai: hd_thumb IN_VIDEO OUT_JPG [DETIK]
hd_thumb() {
  local in=$1 out=$2 t=${3:-1}
  [[ -f $in ]] || die "input tidak ada: $in"
  local wh w h; wh=$(probe_wh "$in"); w=${wh%x*}; h=${wh#*x}
  local scale; if (( w < h )); then scale=720:-2; else scale=-2:720; fi
  ffmpeg -hide_banner -y -ss "$t" -i "$in" -frames:v 1 -vf "scale=$scale" -q:v 2 -update 1 "$out"
}

usage() {
  cat <<'EOF'
wa-hd-status.sh - HD Status Toolkit (bersih, tanpa iklan)

  video       IN OUT [WATERMARK_PNG|-] [START_SEC] [DUR_SEC]
  photo       IN OUT
  photo-video IN_IMAGE OUT_MP4 [WATERMARK_PNG|-]
  thumb       IN_VIDEO OUT_JPG [DETIK]

Contoh:
  ./wa-hd-status.sh video in.mp4 out.mp4
  ./wa-hd-status.sh video in.mp4 out.mp4 logo.png 2.5 14
  ./wa-hd-status.sh photo in.jpg out.jpg
  ./wa-hd-status.sh photo-video foto.jpg story.mp4 logo.png
  ./wa-hd-status.sh thumb in.mp4 cover.jpg 1.5
EOF
}

cmd=${1:-}; shift || true
case "$cmd" in
  video)       hd_video "$@" ;;
  photo)       hd_photo "$@" ;;
  photo-video) hd_photo_video "$@" ;;
  thumb)       hd_thumb "$@" ;;
  *)           usage; exit 1 ;;
esac
