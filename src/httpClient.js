'use strict';

/**
 * Cliente HTTP para o motor de testes e a monitorização.
 *
 * Ciclo de vida de cada pedido (conforme a especificação):
 *   1. Abrir a ligação HTTP
 *   2. Recolher a resposta (drena o corpo até um limite, sem o guardar)
 *   3. Medir a latência (início do pedido → fim da resposta)
 *   4. Registar o resultado (devolvido ao chamador)
 *   5. Encerrar ou libertar a ligação (keep-alive do agente, destruído no fim do teste)
 *
 * Não segue redirecções: respostas 3xx contam como OK.
 */
const http = require('node:http');
const https = require('node:https');
const { performance } = require('node:perf_hooks');
const { createGuardedLookup } = require('./security');
const { round } = require('./utils');

const MAX_BODY_BYTES = 65536; // corpo é drenado e descartado — não guardamos conteúdo

function createAgents(maxSockets) {
  return {
    http: new http.Agent({
      keepAlive: true,
      maxSockets,
      maxFreeSockets: Math.max(2, Math.min(maxSockets, 16)),
    }),
    https: new https.Agent({
      keepAlive: true,
      maxSockets,
      maxFreeSockets: Math.max(2, Math.min(maxSockets, 16)),
    }),
  };
}

function destroyAgents(agents) {
  if (!agents) return;
  try {
    agents.http.destroy();
  } catch {
    /* ignora */
  }
  try {
    agents.https.destroy();
  } catch {
    /* ignora */
  }
}

/**
 * Executa um único pedido GET e devolve {status, latencyMs, ok, error?, bytes}.
 * Nunca rejeita a promise — todos os resultados são registados.
 */
function singleRequest(rawUrl, opts = {}) {
  const {
    timeoutMs = 5000,
    agents = null,
    allowPrivate = false,
    register = null,
    unregister = null,
  } = opts;

  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return resolve({ status: 0, latencyMs: 0, ok: false, error: 'INVALID_URL' });
    }

    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const agent = agents ? (isHttps ? agents.https : agents.http) : undefined;
    const started = performance.now();

    let settled = false;
    let req = null;
    let backstop = null;

    const done = (result) => {
      if (settled) return;
      settled = true;
      if (backstop) clearTimeout(backstop);
      if (req && unregister) unregister(req);
      resolve({
        latencyMs: round(performance.now() - started, 2),
        status: 0,
        ok: false,
        ...result,
      });
    };

    try {
      req = lib.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: (url.pathname || '/') + (url.search || ''),
          method: 'GET',
          headers: {
            'User-Agent': 'NevonLinkMonitor/1.0 (authorized-link-check)',
            Accept: '*/*',
          },
          agent,
          lookup: createGuardedLookup(allowPrivate),
        },
        (res) => {
          let bytes = 0;
          res.on('data', (chunk) => {
            bytes += chunk.length;
            if (bytes > MAX_BODY_BYTES) {
              // Liberta a ligação sem guardar o corpo.
              res.destroy();
            }
          });
          res.on('end', () => {
            const status = res.statusCode || 0;
            done({ status, ok: status >= 200 && status < 400, bytes });
          });
          res.on('error', (e) => {
            done({ status: res.statusCode || 0, ok: false, error: e.code || e.message, bytes });
          });
          res.on('close', () => {
            const status = res.statusCode || 0;
            done({ status, ok: status >= 200 && status < 400, bytes });
          });
        }
      );
    } catch (e) {
      return done({ status: 0, ok: false, error: e.code || e.message });
    }

    if (register) register(req);

    req.on('error', (e) => {
      done({ status: 0, ok: false, error: e.code || e.message });
    });

    // Timeout de inactividade do socket + rede de segurança global.
    req.setTimeout(timeoutMs, () => {
      try {
        req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
      } catch {
        /* ignora */
      }
    });
    backstop = setTimeout(() => {
      try {
        req.destroy();
      } catch {
        /* ignora */
      }
      done({ status: 0, ok: false, error: 'ETIMEDOUT' });
    }, timeoutMs + 1500);
    if (backstop.unref) backstop.unref();

    req.end();
  });
}

module.exports = { singleRequest, createAgents, destroyAgents };
