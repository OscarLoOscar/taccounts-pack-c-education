#!/bin/zsh
# Download Tesseract language data used by src/ocr/tesseract.ts.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${TESSDATA_BASE_URL:-https://github.com/tesseract-ocr/tessdata_fast/raw/main}"

for lang in eng chi_tra; do
  echo "Fetching ${lang}.traineddata"
  curl -fL --retry 3 "$BASE/${lang}.traineddata" -o "$ROOT/${lang}.traineddata"
done
