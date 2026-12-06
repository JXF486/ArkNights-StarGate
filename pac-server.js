// ArkNights StarGate - PAC server (127.0.0.1 only)
//
// Serves a PAC script that routes ONLY two hosts through local services:
//   * webviewHost  -> injection proxy  (the single page that gets modified)
//   * targetHost   -> raw TCP tunnel   (observation only, never decrypted)
// Everything else (game API, login, streaming, CDNs) goes DIRECT and never
// touches any local process.
const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('./config.json');

const MITM_PORT = Number(cfg.mitmPort) || 8888;
const TUNNEL_PORT = Number(cfg.tunnelPort) || 8889;
const PAC_PORT = Number(cfg.pacPort) || 8081;
const WEBVIEW_HOST = String(cfg.webviewHost || 'ak-webview.hypergryph.com');
let TARGET_HOST = '';
try { TARGET_HOST = new URL(String(cfg.targetOrigin || 'https://endfield.hypergryph.com')).hostname; } catch (e) {}

const pac = [
  'function FindProxyForURL(url, host) {',
  '  if (dnsDomainIs(host, "' + WEBVIEW_HOST + '")) return "PROXY 127.0.0.1:' + MITM_PORT + '";',
  TARGET_HOST
    ? '  if (dnsDomainIs(host, "' + TARGET_HOST + '")) return "PROXY 127.0.0.1:' + TUNNEL_PORT + '";'
    : '',
  '  return "DIRECT";',
  '}',
  '',
].join('\n');

http
  .createServer(function (req, res) {
    res.writeHead(200, {
      'Content-Type': 'application/x-ns-proxy-autoconfig',
      'Cache-Control': 'no-store',
    });
    res.end(pac);
  })
  .listen(PAC_PORT, '127.0.0.1', function () {
    try { fs.writeFileSync(path.join(__dirname, 'pac.pid'), String(process.pid)); } catch (e) {}
    console.log('PAC server: http://127.0.0.1:' + PAC_PORT + '/proxy.pac (127.0.0.1 only)');
  });