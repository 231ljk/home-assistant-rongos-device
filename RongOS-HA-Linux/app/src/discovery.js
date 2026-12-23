/**
 * 局域网自动发现：找家里/办公室里正在跑的 Home Assistant
 *
 * 四条路并行，谁先回谁算：
 *   1. mDNS（_home-assistant._tcp）—— 和手机 App 一样，HA 自己会广播，最准
 *   2. 本机端口 —— HA 就跑在这台电脑上（含 Docker / Podman 容器）时直接命中
 *   3. Docker / Podman 容器 —— 读容器端口映射，容器叫 homeassistant 或镜像带 homeassistant 就认
 *   4. 网段扫描 —— 老路由器不放组播时兜底，扫本机所在 /24 的 8123 端口
 *
 * 全部只用 Node 内置模块，不装任何依赖，便携版解压即用。
 */
const dgram = require('dgram');
const os = require('os');
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const SERVICE = '_home-assistant._tcp.local';
const CANDIDATE_PORTS = [8123, 8124, 8080, 80];

// ---------------------------------------------------------------------------
// 极简 mDNS：只做「发一次 PTR 查询 + 解析回来的包」，不实现完整协议栈
// ---------------------------------------------------------------------------
function encodeName(name) {
  const parts = name.split('.').filter(Boolean);
  const bufs = parts.map((p) => {
    const b = Buffer.from(p, 'utf8');
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}

function buildQuery(name) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // id
  header.writeUInt16BE(0, 2); // flags: 标准查询
  header.writeUInt16BE(1, 4); // qdcount
  const q = Buffer.concat([encodeName(name), Buffer.from([0, 12, 0, 1])]); // PTR / IN
  return Buffer.concat([header, q]);
}

function readName(buf, offset) {
  const labels = [];
  let jumped = false;
  let cursor = offset;
  let guard = 0;
  while (cursor < buf.length && guard++ < 128) {
    const len = buf[cursor];
    if (len === 0) {
      cursor += 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      const ptr = ((len & 0x3f) << 8) | buf[cursor + 1];
      if (!jumped) offset = cursor + 2;
      cursor = ptr;
      jumped = true;
      continue;
    }
    labels.push(buf.toString('utf8', cursor + 1, cursor + 1 + len));
    cursor += len + 1;
  }
  return { name: labels.join('.'), next: jumped ? offset : cursor };
}

/** 解析一个 mDNS 响应，抽出「实例名 → 地址:端口」 */
function parseResponse(buf) {
  if (buf.length < 12) return null;
  const qd = buf.readUInt16BE(4);
  const an = buf.readUInt16BE(6);
  const ns = buf.readUInt16BE(8);
  const ar = buf.readUInt16BE(10);
  let off = 12;
  for (let i = 0; i < qd; i++) {
    const r = readName(buf, off);
    off = r.next + 4;
  }
  const records = [];
  const total = an + ns + ar;
  for (let i = 0; i < total && off < buf.length; i++) {
    const r = readName(buf, off);
    off = r.next;
    if (off + 10 > buf.length) break;
    const type = buf.readUInt16BE(off);
    const rdlen = buf.readUInt16BE(off + 8);
    off += 10;
    const rdata = buf.slice(off, off + rdlen);
    off += rdlen;
    records.push({ name: r.name, type, rdata });
  }

  let instance = null;
  let target = '';
  let port = 0;
  const addrs = [];
  for (const rec of records) {
    if (rec.type === 12) {
      instance = readName(rec.rdata, 0).name; // PTR → 实例全名
    } else if (rec.type === 33 && rec.rdata.length >= 6) {
      port = rec.rdata.readUInt16BE(4);
      target = readName(rec.rdata, 6).name; // SRV → 主机名
    } else if (rec.type === 1 && rec.rdata.length === 4) {
      addrs.push({ host: rec.name, ip: Array.from(rec.rdata).join('.') });
    }
  }
  if (!instance && !port) return null;
  const host = target || (instance || '').split('.')[0];
  const ip = (addrs.find((a) => a.host === host) || addrs[0] || {}).ip || '';
  return {
    name: (instance || 'Home Assistant').split('.')[0],
    host: ip || host,
    port: port || 8123,
  };
}

function mdnsScan(timeout = 3000) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      resolve([...found.values()]);
    };

    sock.on('message', (msg, rinfo) => {
      const hit = parseResponse(msg);
      if (!hit) return;
      const host = net.isIP(hit.host) ? hit.host : rinfo.address;
      const key = host + ':' + hit.port;
      if (!found.has(key)) found.set(key, { ...hit, host, source: 'mdns' });
    });
    sock.on('error', finish);

    try {
      sock.bind(MDNS_PORT, () => {
        try {
          sock.addMembership(MDNS_ADDR);
          sock.setMulticastTTL(255);
        } catch {
          /* 某些系统不允许，仍可收到单播响应 */
        }
        const q = buildQuery(SERVICE);
        sock.send(q, 0, q.length, MDNS_PORT, MDNS_ADDR);
        setTimeout(() => {
          try {
            sock.send(q, 0, q.length, MDNS_PORT, MDNS_ADDR);
          } catch {
            /* ignore */
          }
        }, 700);
      });
    } catch {
      finish();
    }
    setTimeout(finish, timeout);
  });
}

// ---------------------------------------------------------------------------
// HTTP 探测：确认这个地址真的是 HA，并尽量拿到版本
// ---------------------------------------------------------------------------
function httpGet(url, timeout = 1200) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return resolve(null);
    }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method: 'GET',
        timeout,
        rejectUnauthorized: false,
        headers: { 'User-Agent': 'RongOS-HA-PC/2026.1.4' },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          if (raw.length < 4000) raw += c;
        });
        res.on('end', () => resolve({ status: res.statusCode, body: raw, headers: res.headers }));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** 一个候选地址是不是 HA：/api/ 返回 200 且带 "API running" */
async function probe(host, port, source) {
  for (const scheme of ['http', 'https']) {
    const base = `${scheme}://${host}:${port}`;
    const res = await httpGet(base + '/api/', 1500);
    if (res && res.status === 200 && /API running/i.test(res.body || '')) {
      let version = '';
      const manifest = await httpGet(base + '/manifest.json', 1200);
      if (manifest && manifest.status === 200) {
        try {
          version = JSON.parse(manifest.body).version || '';
        } catch {
          /* ignore */
        }
      }
      return { name: 'Home Assistant', host, port, url: base, version, source };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 本机 / 容器：HA 可能就装在这台电脑上
// ---------------------------------------------------------------------------
function unixGet(socketPath, path, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.request({ socketPath, path, method: 'GET', timeout }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** Docker Desktop 开了 TCP 端口（2375/2376）时走 HTTP API */
function dockerHttpGet(host, port, path, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.request({ hostname: host, port, path, method: 'GET', timeout }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

function collectContainers(list, hits) {
  if (!Array.isArray(list)) return;
  for (const c of list) {
    const image = (c.Image || '').toLowerCase();
    const names = (c.Names || []).join(',').toLowerCase();
    const ports = c.Ports || [];
    const looksHA = /home.?assistant/.test(image) || /home.?assistant/.test(names);
    const mapped = ports.filter((p) => p.PublicPort && p.PrivatePort);
    for (const p of mapped) {
      const looksLikeHA = looksHA || p.PrivatePort === 8123;
      if (!looksLikeHA) continue;
      hits.push({ host: '127.0.0.1', port: p.PublicPort, source: 'docker', hint: c.Names && c.Names[0] });
    }
  }
}

async function containerScan() {
  const hits = [];
  const dh = process.env.DOCKER_HOST || '';

  // Windows Docker Desktop：命名管道无法直接走 Unix socket，优先 TCP API（2375/2376，或 DOCKER_HOST 指定）
  const tcpMatch = dh.match(/^tcp:\/\/(.+):(\d+)$/);
  const tcpTargets = tcpMatch
    ? [{ host: tcpMatch[1], port: Number(tcpMatch[2]) }]
    : process.platform === 'win32'
      ? [{ host: '127.0.0.1', port: 2375 }, { host: '127.0.0.1', port: 2376 }]
      : [];
  for (const t of tcpTargets) {
    collectContainers(await dockerHttpGet(t.host, t.port, '/containers/json'), hits);
  }

  // Linux / Podman：Unix socket
  const sockets = [
    dh.startsWith('unix://') ? dh.slice(7) : '/var/run/docker.sock',
    '/run/podman/podman.sock',
  ].filter(Boolean);
  for (const sock of sockets) {
    if (!fs.existsSync(sock)) continue;
    collectContainers(await unixGet(sock, '/containers/json'), hits);
  }
  return hits;
}

// ---------------------------------------------------------------------------
// 网段扫描：兜底
// ---------------------------------------------------------------------------
function localSubnets() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const it of list || []) {
      if (it.family !== 'IPv4' || it.internal) continue;
      const ip = it.address;
      if (/^169\.254\./.test(ip)) continue;
      out.push(ip.split('.').slice(0, 3).join('.'));
    }
  }
  return [...new Set(out)];
}

function tcpOpen(host, port, timeout = 350) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeout);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
    s.connect(port, host);
  });
}

async function sweep(subnet, onProgress) {
  const hosts = [];
  for (let i = 1; i <= 254; i++) hosts.push(`${subnet}.${i}`);
  const found = [];
  const concurrency = 96;
  let index = 0;
  let done = 0;

  async function worker() {
    while (index < hosts.length) {
      const host = hosts[index++];
      const ok = await tcpOpen(host, 8123);
      done += 1;
      if (onProgress && done % 32 === 0) onProgress(done, hosts.length);
      if (ok) found.push({ host, port: 8123, source: 'sweep' });
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return found;
}

// ---------------------------------------------------------------------------
// 对外入口
// ---------------------------------------------------------------------------
/**
 * @param {{ deep?: boolean, onProgress?: (p:{phase:string, done:number, total:number}) => void }} opts
 */
async function discover(opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const candidates = new Map();
  const add = (c) => {
    const key = `${c.host}:${c.port}`;
    if (!candidates.has(key)) candidates.set(key, c);
  };

  onProgress({ phase: 'mdns', done: 0, total: 1 });
  const [mdns, containers] = await Promise.all([mdnsScan(2600), containerScan()]);
  mdns.forEach(add);
  containers.forEach(add);

  // 本机常见端口 + 本机常见主机名
  const localHosts = ['127.0.0.1', 'localhost', 'homeassistant.local', 'homeassistant'];
  for (const h of localHosts) {
    for (const p of CANDIDATE_PORTS) add({ host: h, port: p, source: 'local' });
  }
  for (const c of candidates) {
    if (c.url) continue;
    c.url = 'http://' + c.host + ':' + c.port;
  }

  if (opts.deep !== false) {
    for (const subnet of localSubnets()) {
      onProgress({ phase: 'sweep', done: 0, total: 254, subnet });
      const hits = await sweep(subnet, (d, t) => onProgress({ phase: 'sweep', done: d, total: t, subnet }));
      hits.forEach(add);
    }
  }

  // 逐个确认真的是 HA（并发 8，避免打爆老旧路由器）
  onProgress({ phase: 'verify', done: 0, total: candidates.size });
  const list = [...candidates.values()];
  const results = [];
  let cursor = 0;
  let checked = 0;
  async function worker() {
    while (cursor < list.length) {
      const c = list[cursor++];
      const hit = await probe(c.host, c.port, c.source);
      checked += 1;
      onProgress({ phase: 'verify', done: checked, total: list.length });
      if (hit) {
        if (c.hint) hit.hint = c.hint;
        results.push(hit);
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));

  // 去重：同一台机器可能被 mDNS、网段扫描、本机探测各报一次
  const norm = (r) => {
    let host = r.host;
    if (host === 'localhost') host = '127.0.0.1';
    if (host === 'homeassistant') host = 'homeassistant.local';
    return host + ':' + r.port;
  };
  const seen = new Map();
  const unique = [];
  for (const r of results) {
    const key = norm(r);
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, r);
      unique.push(r);
      continue;
    }
    // 同一地址被多条路径发现时，保留信息来源更“可信”的那条
    const better = rank(r) < rank(prev) ? r : prev;
    seen.set(key, better);
    const i = unique.indexOf(prev);
    if (i >= 0) unique[i] = better;
  }

  // 本机装的排前面，其次是 mDNS 报出名字的
  unique.sort((a, b) => rank(a) - rank(b));
  return unique;
}

function rank(r) {
  const base = { docker: 0, local: 1, mdns: 2, sweep: 3 }[r.source] ?? 4;
  return base + (r.version ? 0 : 0.5);
}

module.exports = { discover, probe, mdnsScan, containerScan, localSubnets };
