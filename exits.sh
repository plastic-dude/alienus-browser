#!/usr/bin/env bash
# Start free exits on an Actions runner: WARP (wgcf + wireproxy, anonymous, no account) on socks5 127.0.0.1:40000, Tor on 127.0.0.1:9050.
# Usage: exits.sh warp|tor|all. Prints nothing secret (the wgcf profile stays on the VM and dies with it).
set -u
want="${1:-all}"
mkdir -p /tmp/exits && cd /tmp/exits
if [[ "$want" == warp || "$want" == all ]]; then
  # v103: pinned release URLs (the unauthenticated GitHub API lookup is rate-limited on shared runner IPs: no wgcf, no WARP)
  ( curl -sfL --retry 2 -o wgcf https://github.com/ViRb3/wgcf/releases/download/v2.3.1/wgcf_2.3.1_linux_amd64 && chmod +x wgcf
    curl -sfL --retry 2 https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_amd64.tar.gz | tar xz wireproxy
    for t in 1 2 3; do ./wgcf register --accept-tos >/dev/null 2>&1 && break; sleep $((t * 3)); done
    ./wgcf generate >/dev/null 2>&1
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
