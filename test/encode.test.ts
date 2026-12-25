import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { init, encode } from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const WOFF2_MAGIC = new Uint8Array([0x77, 0x4f, 0x46, 0x32]); // 'wOF2'
const wasmBuf = readFileSync(join(__dirname, '..', 'dist', 'encoder.wasm'));
const ttfBytes = new Uint8Array(
  readFileSync(join(__dirname, 'fixtures', 'Abel-Regular.ttf'))
);

/** Copy a TTF with the OVERLAP_SIMPLE flag set on glyph 0 */
function withOverlapFlag(ttf: Uint8Array): Uint8Array {
  const font = ttf.slice();
  const view = new DataView(font.buffer);
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...font.subarray(record, record + 4)) !== 'glyf') continue;
    const glyph = view.getUint32(record + 8);
    const instructions = glyph + 10 + view.getInt16(glyph) * 2;
    font[instructions + 2 + view.getUint16(instructions)] |= 0x40;
    return font;
  }
  throw new Error('glyf table not found');
}

describe('woff2-encode-wasm', () => {
  beforeAll(async () => {
    await init(wasmBuf);
  });

  describe('encode()', () => {
    it('encodes a valid TTF to WOFF2', async () => {
      const result = await encode(ttfBytes);

      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBeGreaterThan(0);
      expect(result.length).toBeLessThan(ttfBytes.length);
      expect(result.slice(0, 4)).toEqual(WOFF2_MAGIC);
    });

    it('returns a fresh copy (not a view into Wasm memory)', async () => {
      const a = await encode(ttfBytes);
      const b = await encode(ttfBytes);

      expect(a).toEqual(b);
      expect(a.buffer).not.toBe(b.buffer);
    });

    it('handles repeated calls without memory corruption', async () => {
      const results: Uint8Array[] = [];
      for (let i = 0; i < 5; i++) {
        results.push(await encode(ttfBytes));
      }

      for (let i = 1; i < results.length; i++) {
        expect(results[i]).toEqual(results[0]);
      }
    });

    it('preserves the glyf OVERLAP_SIMPLE flag', async () => {
      // google/woff2 before 1.0.3 dropped the flag, so both outputs were identical.
      expect(await encode(withOverlapFlag(ttfBytes))).not.toEqual(await encode(ttfBytes));
    });

    it('rejects empty input', async () => {
      await expect(encode(new Uint8Array(0))).rejects.toThrow(
        /non-empty Uint8Array/
      );
    });

    it('rejects garbage input', async () => {
      await expect(
        encode(new Uint8Array([0xde, 0xad, 0xbe, 0xef]))
      ).rejects.toThrow(/encoding failed/);
    });

    it('rejects non-Uint8Array input', async () => {
      // @ts-expect-error intentional bad input
      await expect(encode('not bytes')).rejects.toThrow(/non-empty Uint8Array/);
    });
  });

  describe('init()', () => {
    it('is idempotent — calling init() again is a no-op', async () => {
      await init(wasmBuf);
      const result = await encode(ttfBytes);
      expect(result.length).toBeGreaterThan(0);
    });
  });

  // NOTE: The instantiateStreaming branch (content-type: application/wasm) is
  // not tested here because Node.js does not expose WebAssembly.instantiateStreaming.
  // Mocking a browser-only API just for coverage would add complexity without
  // catching real bugs — the branch delegates directly to the standard Web API
  // with no additional logic beyond the MIME-type guard tested below.
  describe('init() with Response source', () => {
    it('accepts a Response with non-wasm content-type (fallback path)', async () => {
      const { init: freshInit, encode: freshEncode } = await import(
        '../src/index.js?response-fallback'
      );
      const response = new Response(wasmBuf, {
        headers: { 'content-type': 'application/octet-stream' },
      });
      await freshInit(response);
      const result = await freshEncode(ttfBytes);
      expect(result.slice(0, 4)).toEqual(WOFF2_MAGIC);
    });

    it('accepts a Promise<Response>', async () => {
      const { init: freshInit, encode: freshEncode } = await import(
        '../src/index.js?promise-response'
      );
      const response = Promise.resolve(
        new Response(wasmBuf, {
          headers: { 'content-type': 'application/octet-stream' },
        })
      );
      await freshInit(response);
      const result = await freshEncode(ttfBytes);
      expect(result.slice(0, 4)).toEqual(WOFF2_MAGIC);
    });

    it('rejects a non-ok Response with an actionable error', async () => {
      const { init: freshInit } = await import(
        '../src/index.js?response-not-ok'
      );
      const response = new Response('Not Found', { status: 404 });
      await expect(freshInit(response)).rejects.toThrow(/HTTP 404/);
    });

    it('allows retry after a failed init', async () => {
      const { init: freshInit, encode: freshEncode } = await import(
        '../src/index.js?retry-after-fail'
      );
      // First attempt: bad source → should fail
      await expect(freshInit(new Uint8Array([0xde, 0xad]))).rejects.toThrow();
      // Second attempt: valid source → should succeed
      await freshInit(wasmBuf);
      const result = await freshEncode(ttfBytes);
      expect(result.slice(0, 4)).toEqual(WOFF2_MAGIC);
    });
  });
});
