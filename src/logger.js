'use strict';

/** Registo simples com carimbo temporal ISO. */
function ts() {
  return new Date().toISOString();
}

module.exports = {
  info: (...args) => console.log(`[${ts()}] INFO `, ...args),
  warn: (...args) => console.warn(`[${ts()}] AVISO`, ...args),
  error: (...args) => console.error(`[${ts()}] ERRO `, ...args),
};
