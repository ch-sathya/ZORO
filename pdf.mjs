import { execFile } from 'node:child_process';

export async function extractPdf(bytes, signal, library = false) {
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('The selected file is not a PDF.');
  const text = await new Promise((resolve, reject) => {
    const child = execFile(process.env.ZORO_PDFTOTEXT || 'pdftotext',
      ['-f', '1', '-l', library ? '200' : '20', '-enc', 'UTF-8', ...(library ? [] : ['-nopgbrk']), '-', '-'],
      { timeout: library ? 20_000 : 10_000, maxBuffer: library ? 1_500_000 : 512_000, signal }, (error, stdout) => {
        if (error?.code === 'ENOENT') return reject(new Error('PDF text extraction is unavailable on this server.'));
        if (error) return reject(new Error('Could not extract this PDF. Check that it opens without a password.'));
        resolve(library ? stdout : stdout.trim());
      });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
  if (!text.trim()) throw new Error('This PDF has no selectable text. Use a text export or an OCR copy.');
  return library ? text.split('\f') : { text: text.slice(0, 48_000), truncated: text.length > 48_000 };
}
