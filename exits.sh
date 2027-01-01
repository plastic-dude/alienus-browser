#!/usr/bin/env bash
# Start free exits on an Actions runner: WARP (wgcf + wireproxy, anonymous, no account) on socks5 127.0.0.1:40000, Tor on 127.0.0.1:9050.
# Usage: exits.sh warp|tor|all. Prints nothing secret (the wgcf profile stays on the VM and dies with it).
set -u
want="${1:-all}"
mkdir -p /tmp/exits && cd /tmp/exits
if [[ "$want" == warp || "$want" == all ]]; then
  ( u=$(curl -s https://api.github.com/repos/ViRb3/wgcf/releases/latest | grep -o 'https://[^"]*linux_amd64' | head -1)
    curl -sL -o wgcf "$u" && chmod +x wgcf
    curl -sL https://github.com/pufferffish/wireproxy/releases/latest/download/wireproxy_linux_amd64.tar.gz | tar xz wireproxy
    ./wgcf register --accept-tos >/dev/null 2>&1 && ./wgcf generate >/dev/null 2>&1
    { cat wgcf-profile.conf; printf '\n[Socks5]\nBindAddress = 127.0.0.1:40000\n'; } > wp.conf
    sed -i '/^DNS/d' wp.conf; sed -i 's/^\[Interface\]/[Interface]\nDNS = 1.1.1.1/' wp.conf
    nohup ./wireproxy -c wp.conf >/dev/null 2>&1 &
  ) || echo "warp setup failed"
fi
if [[ "$want" == tor || "$want" == all ]]; then
  ( command -v tor >/dev/null || (apt-get update -qq >/dev/null 2>&1; apt-get install -y -qq tor >/dev/null 2>&1)
    nohup tor --SocksPort 9050 --Log "notice file /tmp/exits/tor.log" >/dev/null 2>&1 & ) || echo "tor setup failed"
fi
for i in $(seq 1 60); do
  ok=1
  [[ "$want" == warp || "$want" == all ]] && ! curl -s -m 5 --socks5-hostname 127.0.0.1:40000 https://api.ipify.org >/dev/null 2>&1 && ok=0
  [[ "$want" == tor || "$want" == all ]] && ! grep -q "Bootstrapped 100" /tmp/exits/tor.log 2>/dev/null && ok=0
  [[ $ok == 1 ]] && break; sleep 2
done
echo "exits ready ($want)"
