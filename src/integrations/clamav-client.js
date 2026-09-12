const net = require('node:net');
const settings = require('../config/settings');

function configured() {
  return Boolean(settings.clamav.host);
}

function exchange(writeRequest, timeoutMs) {
  if (!configured()) {
    const error = new Error('ClamAV is not configured');
    error.code = 'CLAMAV_UNAVAILABLE';
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: settings.clamav.host, port: settings.clamav.port });
    const chunks = [];
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.setTimeout(timeoutMs, () => {
      const error = new Error('ClamAV timeout');
      error.code = 'CLAMAV_UNAVAILABLE';
      finish(error);
    });
    socket.once('error', (error) => {
      error.code = 'CLAMAV_UNAVAILABLE';
      finish(error);
    });
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.once('end', () => finish(null, Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim()));
    socket.once('connect', () => writeRequest(socket));
  });
}

async function scan(buffer) {
  const response = await exchange((socket) => {
    socket.write('zINSTREAM\0');
    for (let offset = 0; offset < buffer.length; offset += 64 * 1024) {
      const chunk = buffer.subarray(offset, Math.min(buffer.length, offset + 64 * 1024));
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(chunk.length);
      socket.write(header);
      socket.write(chunk);
    }
    socket.end(Buffer.alloc(4));
  }, settings.clamav.scanTimeoutMs);
  if (/\bFOUND$/i.test(response)) return { clean: false, signature: response.replace(/^stream:\s*/i, '') };
  if (/\bOK$/i.test(response)) return { clean: true };
  const error = new Error(`Unexpected ClamAV response: ${response.slice(0, 200)}`);
  error.code = 'CLAMAV_UNAVAILABLE';
  throw error;
}

async function health() {
  if (!configured()) return { configured: false, available: false };
  try {
    const response = await exchange((socket) => socket.end('zPING\0'), settings.clamav.connectTimeoutMs);
    return { configured: true, available: response === 'PONG' };
  } catch {
    return { configured: true, available: false };
  }
}

module.exports = { scan, health };
