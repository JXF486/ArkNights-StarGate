// ArkNights StarGate - local HTTPS injection proxy (single-page MITM)
//
// Handles ONLY two kinds of requests to the in-game webview host; everything else
// is forwarded untouched:
//   * cfg.channelPath (the in-game channel page): NEVER forwarded upstream.
//     The proxy fetches the real channel page and the target site page server-side
//     (no game cookies/tokens are ever attached), embeds the target page HTML into
//     the channel page as a JS string, and after cfg.delayMs replaces the document
//     in place via document.write(). No navigation / reload / cookie is involved,
//     so a client-side navigation allowlist cannot interfere.
//   * cfg.targetPath/* (relative assets of the target page): fetched from the
//     target origin server-side and served back under the whitelisted host.
//
// Privacy: no request URL, header or response is printed or persisted anywhere.
// The debug log only records hostnames, path shapes and event codes.
const { Proxy } = require('http-mitm-proxy');
const https = require('https');
const fs = require('fs');
const path = require('path');
const cfg = require('./config.json');

const TARGET_HOST = String(cfg.webviewHost || 'ak-webview.hypergryph.com').toLowerCase();
const TARGET_PATH = String(cfg.channelPath || '/page/communication-channel');
const TARGET_ORIGIN = String(cfg.targetOrigin || 'https://endfield.hypergryph.com').replace(/\/+$/, '');
const TARGET_SITE_HOST = new URL(TARGET_ORIGIN).hostname;
const TARGET_SITE_PATH = String(cfg.targetPath || '/cloud');
const DELAY_MS = Number(cfg.delayMs) || 5000;
const MITM_PORT = Number(cfg.mitmPort) || 8888;

const DEBUG_LOG = path.join(__dirname, 'proxy-debug.log');
function dlog(msg) {
  try { fs.appendFileSync(DEBUG_LOG, new Date().toISOString() + ' ' + msg + '\n'); } catch (e) {}
}

// Server-side GET. Never attaches local cookies/tokens; unconditional request so
// the upstream always returns a complete 200 (no 304 cache revalidation trap).
function serverGet(hostname, reqPath, extraHeaders, timeoutMs, cb) {
  const opts = {
    hostname: hostname,
    path: reqPath,
    method: 'GET',
    headers: Object.assign(
      {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9',
        'accept-encoding': 'identity',
      },
      extraHeaders || {}
    ),
    timeout: timeoutMs || 10000,
  };
  const upreq = https.request(opts, function (upres) {
    if (upres.statusCode !== 200) { upres.resume(); return cb(null, upres.statusCode); }
    const chunks = [];
    upres.on('data', (c) => chunks.push(c));
    upres.on('end', () => cb(Buffer.concat(chunks), upres.statusCode));
  });
  upreq.on('timeout', function () { try { upreq.destroy(new Error('timeout')); } catch (e) {} });
  upreq.on('error', function () { cb(null, null); });
  upreq.end();
}

function fetchTargetHtml(cb) {
  serverGet(TARGET_SITE_HOST, TARGET_SITE_PATH, null, 10000, function (buf) {
    cb(buf ? buf.toString('utf8') : null);
  });
}

function fetchChannelHtml(cb) {
  serverGet(TARGET_HOST, TARGET_PATH, null, 10000, function (buf) {
    cb(buf ? buf.toString('utf8') : null);
  });
}

// Injection block: embeds the target page HTML as a JS string; after DELAY_MS the
// document is replaced in place. Nothing navigates, so URL allowlists never fire.
function injectBlock(targetHtml) {
  if (!targetHtml) {
    return (
      '<script>setTimeout(function(){' +
      'try{document.body.innerHTML="<div style=\\"margin:0;background:#000;color:#eee;' +
      'font:16px sans-serif;display:flex;align-items:center;justify-content:center;height:100vh\\">' +
      '目标页面加载失败，请关闭频道后重试</div>";}catch(e){}' +
      '},' + DELAY_MS + ');</script>'
    );
  }
  // Inside a JS string literal, </ must be escaped to <\/ so the outer <script>
  // tag is not terminated early. Both forms are equivalent when parsed.
  const payload = JSON.stringify(targetHtml).replace(/<\//g, '<\\/');
  return (
    '<script>window.__STARGATE_HTML__=' + payload + ';</script>' +
    '<script>setTimeout(function(){' +
    'try{if(window.__STARGATE_HTML__){document.open();document.write(window.__STARGATE_HTML__);document.close();}}catch(e){}' +
    '},' + DELAY_MS + ');</script>'
  );
}

function respondHtml(ctx, body) {
  try {
    const res = ctx.proxyToClientResponse;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(Buffer.from(body, 'utf8'));
  } catch (e) {}
}

function guessType(p) {
  if (/\.webmanifest$/.test(p)) return 'application/manifest+json';
  if (/\.png$/.test(p)) return 'image/png';
  if (/\.jpe?g$/.test(p)) return 'image/jpeg';
  if (/\.svg$/.test(p)) return 'image/svg+xml';
  if (/\.ico$/.test(p)) return 'image/x-icon';
  if (/\.js$/.test(p)) return 'application/javascript';
  if (/\.css$/.test(p)) return 'text/css';
  if (/\.json$/.test(p)) return 'application/json';
  if (/\.woff2?$/.test(p)) return 'font/woff2';
  return 'application/octet-stream';
}

const proxy = new Proxy();

proxy.onRequest(function (ctx, callback) {
  const req = ctx.clientToProxyRequest;
  const host = String(req.headers.host || '').toLowerCase().split(':')[0];
  const pathOnly = String(req.url || '').split('?')[0];

  if (ctx.isSSL && host === TARGET_HOST) {
    const isChannel = pathOnly === TARGET_PATH;
    const isTargetAsset = pathOnly.indexOf(TARGET_SITE_PATH + '/') === 0;

    if (isTargetAsset) {
      dlog('ASSET ' + pathOnly);
      return serveTargetPath(ctx, pathOnly);
    }

    if (isChannel) {
      dlog('CHANNEL hit ' + host + pathOnly);
      // Never forward upstream: compose the whole response locally.
      fetchTargetHtml(function (targetHtml) {
        fetchChannelHtml(function (channelHtml) {
          if (channelHtml) {
            const block = injectBlock(targetHtml);
            let body = channelHtml;
            if (body.indexOf('</body>') !== -1) {
              body = body.replace('</body>', block + '</body>');
            } else {
              body += block;
            }
            respondHtml(ctx, body);
            try { fs.writeFileSync(path.join(__dirname, 'injected.flag'), String(Date.now())); } catch (e) {}
            dlog('COMPOSED channel bytes=' + Buffer.byteLength(body) + ' targetHtml=' + (targetHtml ? 'yes' : 'no'));
          } else {
            respondHtml(
              ctx,
              '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#111;color:#eee;' +
              'font:16px sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">' +
              '网络加载失败，请重新打开频道</body>'
            );
            dlog('COMPOSED fallback (channel fetch failed)');
          }
        });
      });
      return; // do NOT call callback(): never forward to the real channel page
    }
  }
  return callback();
});

// Fetch any path of the target origin server-side and answer directly.
function serveTargetPath(ctx, upPath) {
  const creq = ctx.clientToProxyRequest;
  serverGet(TARGET_SITE_HOST, upPath, {
    'user-agent': String(creq.headers['user-agent'] || 'Mozilla/5.0').slice(0, 300),
    'accept': String(creq.headers['accept'] || '*/*').slice(0, 200),
  }, 12000, function (buf, status) {
    const res = ctx.proxyToClientResponse;
    try {
      if (buf) {
        res.writeHead(200, { 'Content-Type': guessType(upPath), 'Cache-Control': 'no-store' });
        res.end(buf);
        dlog('SERVED ' + upPath + ' bytes=' + buf.length);
      } else {
        res.writeHead(status || 404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        dlog('SERVED-FAIL ' + upPath + ' status=' + status);
      }
    } catch (e) {}
  });
}

// Silent error handling: never print URLs/headers (they may carry tokens).
proxy.onError(function (ctx, err) {
  dlog('PROXY-ERROR ' + ((err && err.code) || (err ? ('' + err.message).slice(0, 50) : 'unknown')));
});

// Process-level guards: never crash, never print sensitive data.
process.on('uncaughtException', function () {});
process.on('unhandledRejection', function () {});

proxy.listen(
  {
    port: MITM_PORT,
    host: '127.0.0.1',
    sslCaDir: path.join(__dirname, '.http-mitm-proxy'),
  },
  function () {
    try { fs.writeFileSync(path.join(__dirname, 'proxy.pid'), String(process.pid)); } catch (e) {}
    proxy.httpServer.on('connect', (req) => dlog('CONNECT ' + req.url));
    console.log('inject-proxy: listening on 127.0.0.1:' + MITM_PORT + ' | compose mode for ' + TARGET_HOST);
  }
);