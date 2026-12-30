import zlib from 'node:zlib';

const COMPRESSIBLE_TYPES =
  /^(text\/|application\/json|application\/javascript|application\/manifest\+json|image\/svg\+xml|application\/xml)/i;

/**
 * Native Node.js Brotli (br) + Gzip HTTP response compression middleware.
 * Prefers Brotli when the client sends `Accept-Encoding: br`.
 */
export function brotliCompression({ thresholdBytes = 512, brotliQuality = 4 } = {}) {
  return (req, res, next) => {
    const accept = String(req.headers['accept-encoding'] || '');
    const supportsBr = /\bbr\b/i.test(accept);
    const supportsGzip = /\bgzip\b/i.test(accept);

    if ((!supportsBr && !supportsGzip) || req.method === 'HEAD') {
      return next();
    }

    const originalEnd = res.end.bind(res);
    const originalWrite = res.write.bind(res);
    const chunks = [];
    let bypassed = false;

    function shouldCompress() {
      if (res.headersSent && res.getHeader('Content-Encoding')) return false;
      const ctype = String(res.getHeader('Content-Type') || '');
      if (!COMPRESSIBLE_TYPES.test(ctype)) return false;
      return true;
    }

    res.write = (chunk, encoding, cb) => {
      if (bypassed) return originalWrite(chunk, encoding, cb);
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
      }
      if (typeof cb === 'function') cb();
      return true;
    };

    res.end = (chunk, encoding, cb) => {
      if (bypassed) return originalEnd(chunk, encoding, cb);
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
      }

      const raw = Buffer.concat(chunks);
      res.setHeader('Vary', 'Accept-Encoding');

      if (!shouldCompress() || raw.length < thresholdBytes) {
        bypassed = true;
        if (!res.headersSent && raw.length > 0) {
          res.setHeader('Content-Length', raw.length);
        }
        return originalEnd(raw, cb);
      }

      const done = (err, compressed, encName) => {
        bypassed = true;
        if (err || !compressed || compressed.length >= raw.length) {
          if (!res.headersSent) res.setHeader('Content-Length', raw.length);
          return originalEnd(raw, cb);
        }
        if (!res.headersSent) {
          res.removeHeader('Content-Length');
          res.setHeader('Content-Encoding', encName);
          res.setHeader('Content-Length', compressed.length);
          res.setHeader('X-Compression', encName);
        }
        return originalEnd(compressed, cb);
      };

      if (supportsBr) {
        zlib.brotliCompress(
          raw,
          {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
              [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
            },
          },
          (err, buf) => done(err, buf, 'br')
        );
      } else {
        zlib.gzip(raw, { level: 6 }, (err, buf) => done(err, buf, 'gzip'));
      }
    };

    next();
  };
}
