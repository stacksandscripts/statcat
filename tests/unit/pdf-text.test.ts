import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { pdfText } from './pdf-text';

/** One pdfkit-shaped stream object around deflated page content. */
function streamOf(content: string): { pdf: Buffer; lastByte: number } {
  const data = deflateSync(Buffer.from(content, 'latin1'));
  const pdf = Buffer.concat([
    Buffer.from(`<<\n/Length ${data.length}\n/Filter /FlateDecode\n>>\nstream\n`, 'latin1'),
    data,
    Buffer.from('\nendstream\n', 'latin1'),
  ]);
  return { pdf, lastByte: data[data.length - 1]! };
}

const run = (text: string) => `[<${Buffer.from(text, 'latin1').toString('hex')}>] TJ`;

describe('pdfText', () => {
  it('reads the runs of a deflated content stream', () => {
    expect(pdfText(streamOf(`BT ${run('Invented')} ${run('Goods')} ET`).pdf)).toEqual([
      'Invented',
      'Goods',
    ]);
  });

  it('keeps a stream whose deflated bytes end in a carriage return', () => {
    // Deflated data ends with any byte. This content's ends with 0x0D, which
    // the helper once took for a line ending and dropped, losing the whole
    // page's text: the export-routes PDF test failed that way in CI.
    const { pdf, lastByte } = streamOf(`BT 1 0 0 1 1899 700 Tm\n${run('Export Fixture')}\nET`);
    expect(lastByte).toBe(0x0d);
    expect(pdfText(pdf)).toEqual(['Export Fixture']);
  });
});
