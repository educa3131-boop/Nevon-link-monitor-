'use strict';

/**
 * Protecção anti-SSRF e validação de URLs de destino.
 * Por omissão bloqueia IPs privados/reservados e hostnames locais,
 * para impedir que o motor de testes seja usado para alcançar redes internas.
 * ALLOW_PRIVATE_TARGETS=true (apenas desenvolvimento) desactiva o bloqueio.
 */
const dns = require('node:dns');
const net = require('node:net');

function isPrivateIp(ip) {
  if (!ip) return true;
  const v = String(ip).toLowerCase().replace(/^\[|\]$/g, '');

  if (net.isIPv6(v)) {
    if (v === '::' || v === '::1') return true;
    if (v.startsWith('fc') || v.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(v)) return true; // link-local fe80::/10
    const m = v.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (m) return isPrivateIp(m[1]);
    const hex = v.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const a = Number.parseInt(hex[1], 16);
      const b = Number.parseInt(hex[2], 16);
      return isPrivateIp(`${(a >> 8) & 255}.${a & 255}.${(b >> 8) & 255}.${b & 255}`);
    }
    return false;
  }

  if (!net.isIPv4(v)) return true; // não analisável → bloqueia
  const parts = v.split('.').map(Number);
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local / metadados
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reservado
  return false;
}

function isBlockedHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === 'metadata' ||
    h === 'metadata.google.internal'
  );
}

/**
 * Valida uma URL de destino.
 * @returns {{ok: boolean, url?: URL, error?: string}}
 */
function validateTargetUrl(raw, { allowPrivate = false } = {}) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'O URL é obrigatório.' };
  }
  if (raw.length > 2000) {
    return { ok: false, error: 'O URL é demasiado longo (máx. 2000 caracteres).' };
  }
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'URL inválido. Exemplo válido: https://exemplo.pt' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'Apenas são permitidos URLs http:// ou https://.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'URLs com credenciais incorporadas não são permitidos.' };
  }
  if (!url.hostname) {
    return { ok: false, error: 'O URL não tem hostname.' };
  }
  if (!allowPrivate) {
    if (isBlockedHostname(url.hostname)) {
      return { ok: false, error: 'Hostnames locais não são permitidos (política anti-SSRF).' };
    }
    if (net.isIP(url.hostname) && isPrivateIp(url.hostname)) {
      return { ok: false, error: 'IPs privados ou reservados não são permitidos (política anti-SSRF).' };
    }
  }
  return { ok: true, url };
}

/**
 * Cria uma função `lookup` compatível com net/http que rejeita
 * resoluções DNS para IPs privados no momento do pedido.
 */
function createGuardedLookup(allowPrivate = false) {
  return function guardedLookup(hostname, options, callback) {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const opts = options || {};
    dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses)
        ? addresses
        : [{ address: addresses, family: opts.family || 4 }];
      if (!allowPrivate) {
        for (const a of list) {
          if (isPrivateIp(a.address)) {
            const e = new Error(`Destino resolvido para IP bloqueado (${a.address}).`);
            e.code = 'EHOSTBLOCKED';
            return callback(e);
          }
        }
      }
      if (opts.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

module.exports = { isPrivateIp, isBlockedHostname, validateTargetUrl, createGuardedLookup };
