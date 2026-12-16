#!/usr/bin/env bash
# 오라클 클라우드(Always Free) 우분투 서버에 수집기를 깔고, 늘 켜져 있게 systemd 서비스로 등록한다.
#
#   1) 이 프로젝트 폴더를 서버로 옮긴다 (node_modules · data 는 빼고). 예:
#        scp -r flight-deal-radar ubuntu@<서버 IP>:~/
#      또는 GitHub 에 올려 두었다면  git clone <저장소 주소> ~/flight-deal-radar
#   2) 서버에서:
#        cd ~/flight-deal-radar && bash deploy/oracle/install.sh
#      .env 가 없으면 사이트 주소와 올리기 열쇠를 묻는다 (내 PC 의 .env 에 있는 FDR_SITE_URL · FDR_UPLOAD_KEY).
#
# 우분투 22.04 / 24.04, x86_64(AMD 마이크로) · aarch64(Ampere A1) 둘 다 된다.
#   · x86_64  → Google Chrome 을 깐다 (PC 와 같은 브라우저)
#   · aarch64 → 리눅스 ARM 용 Chrome 이 없어서 Playwright 의 Chromium 을 쓴다
# 화면이 없으므로 가상 화면(xvfb) 위에서 창을 띄운다. headless 는 네이버가 막는다.
#
# 다시 돌려도 된다 (이미 깔린 것은 건너뛴다). 지우려면:
#   sudo systemctl disable --now flight-collector && sudo rm /etc/systemd/system/flight-collector.service
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUN_USER="${SUDO_USER:-$USER}"
SERVICE=flight-collector
ARCH="$(uname -m)"
say() { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }

[ -f "$APP_DIR/package.json" ] || { echo "프로젝트 폴더 안에서 돌려 주세요 ($APP_DIR)"; exit 1; }
[ "$RUN_USER" != root ] || { echo "root 가 아닌 사용자(예: ubuntu)로 돌려 주세요. 브라우저를 root 로 띄우지 않기 위해서입니다."; exit 1; }

say "시스템 꾸러미 (xvfb · 한글 글꼴 · git)"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates gnupg git xvfb fonts-noto-cjk >/dev/null

# 1GB 짜리 마이크로 서버는 브라우저를 띄우다 메모리가 모자란다. 스왑을 2GB 잡는다.
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$MEM_MB" -lt 2500 ] && ! swapon --show | grep -q .; then
  say "메모리 ${MEM_MB}MB — 스왑 2GB 만들기"
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# node:sqlite 를 쓰므로 Node 22.5 이상이 필요하다.
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$NODE_MAJOR" -lt 22 ]; then
  say "Node.js 22 설치 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
echo "node $(node --version)"

say "프로젝트 꾸러미 (playwright)"
cd "$APP_DIR"
npm ci --no-audit --no-fund --omit=dev

CHANNEL=chrome
if [ "$ARCH" = x86_64 ]; then
  if ! command -v google-chrome >/dev/null; then
    say "Google Chrome 설치"
    curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq /tmp/chrome.deb >/dev/null
    rm -f /tmp/chrome.deb
  fi
  google-chrome --version
else
  say "ARM 서버 — Playwright 의 Chromium 설치"
  CHANNEL=chromium
  npx playwright install --with-deps chromium
fi

ENV_FILE="$APP_DIR/.env"
touch "$ENV_FILE"
setenv() {   # .env 의 한 줄을 넣거나 바꾼다 (값에 어떤 글자가 있어도 되게 sed 치환은 쓰지 않는다)
  sed -i "/^$1=/d" "$ENV_FILE"; printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
}
getenv() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true; }

if [ -z "$(getenv FDR_SITE_URL)" ]; then
  read -rp "사이트 주소 (FDR_SITE_URL, 예: https://….workers.dev): " v; setenv FDR_SITE_URL "$v"
fi
if [ -z "$(getenv FDR_UPLOAD_KEY)" ]; then
  read -rsp "올리기 열쇠 (FDR_UPLOAD_KEY, 화면에 안 보입니다): " v; echo; setenv FDR_UPLOAD_KEY "$v"
fi
setenv FDR_DEVICE "oracle-$(hostname)"
setenv FDR_DEVICE_NAME "Oracle $(hostname)"
setenv FDR_BROWSER_CHANNEL "$CHANNEL"
chmod 600 "$ENV_FILE"

say "systemd 서비스 등록 ($SERVICE)"
sudo tee /etc/systemd/system/$SERVICE.service >/dev/null <<EOF
[Unit]
Description=Flight Deal Radar collector
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
WorkingDirectory=$APP_DIR
Environment=TZ=Asia/Seoul
ExecStart=/usr/bin/xvfb-run -a --server-args="-screen 0 1280x800x24" $(command -v node) bin/collector.js
Restart=always
RestartSec=60
# 끌 때 돌던 묶음을 마치고 마지막으로 올릴 시간을 준다
TimeoutStopSec=240
KillSignal=SIGTERM
Nice=5

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now $SERVICE

say "끝. 수집기가 돌고 있습니다."
cat <<EOF
  상태 보기   systemctl status $SERVICE
  기록 보기   journalctl -u $SERVICE -f
  멈추기      sudo systemctl stop $SERVICE
  다시 켜기   sudo systemctl restart $SERVICE      (코드를 고친 뒤에도)
몇 분 뒤 내 PC 화면 위쪽의 '수집 PC N대' 가 하나 늘면 연결된 것입니다.
같은 인터넷이 아니므로 내 PC 와 노선을 나눠 맡습니다.
EOF
