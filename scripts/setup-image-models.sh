#!/bin/bash
# Download the single built-in image model + NSFW/anatomy LoRAs for the Electron desktop app.
#   FLUX.2 klein 4B Q4 (mflux-community, 4.62GB) + Party Time NSFW LoRA (0.65) + Anatomy Fixer (2.0)
# Run: scripts/setup-image-models.sh
# Env: NGPLUS_IMAGE_MODELS_DIR (default: ~/Library/Application Support/NgPlusGuild/models)
#      HF_ENDPOINT (default: https://hf-mirror.com; switch to https://huggingface.co if the mirror rate-limits)
set -euo pipefail

TARGET="${NGPLUS_IMAGE_MODELS_DIR:-$HOME/Library/Application Support/NgPlusGuild/models}"
MODEL_DIR="$TARGET/flux2-klein-4b-q4"
LORA_DIR="$TARGET/loras"
HF_EP="${HF_ENDPOINT:-https://hf-mirror.com}"

mkdir -p "$TARGET" "$LORA_DIR"

if [ -f "$MODEL_DIR/transformer/model.safetensors.index.json" ]; then
  echo "✓ 模型已存在：$MODEL_DIR"
else
  command -v hf >/dev/null 2>&1 || { echo "缺少 hf 命令：先运行 uv tool install huggingface-hub" >&2; exit 1; }
  echo "→ 下载 FLUX.2 klein 4B Q4（约 4.62 GB）到 $MODEL_DIR"
  HF_ENDPOINT="$HF_EP" HF_HUB_DISABLE_XET=1 hf download mflux-community/flux2-klein-4b-mflux-q4 --local-dir "$MODEL_DIR"
fi

fetch_lora() {
  local name="$1" id="$2" want="$3"
  local out="$LORA_DIR/$name"
  if [ -f "$out" ] && [ "$(shasum -a 256 "$out" | awk '{print $1}')" = "$want" ]; then
    echo "✓ LoRA 已存在：$name"
    return
  fi
  echo "→ 下载 LoRA $name"
  curl -fL --retry 3 --max-time 900 "https://civitai.com/api/download/models/$id" -o "$out"
  local got
  got="$(shasum -a 256 "$out" | awk '{print $1}')"
  if [ "$got" != "$want" ]; then
    echo "✗ $name SHA-256 不匹配：$got" >&2
    exit 1
  fi
}

fetch_lora party_time_nudity_4b.safetensors 3373883 3a281e338b72e5219d6ffcea6ca8700d436ecb83abbd9c1124814a622f68fa51
fetch_lora klein_anatomy_fixer_4b.safetensors 2617474 e035a00e66790d203f93eb714fa57f768847f316fa5810758dc563fd093a4eb9

echo
echo "完成：$TARGET"
echo "  $MODEL_DIR"
echo "  $LORA_DIR"
echo "重启「二周目协会」后生效（模型只在生成时读取）。"
