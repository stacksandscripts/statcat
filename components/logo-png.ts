/**
 * A WebP logo, redrawn as a PNG in the browser before it is uploaded.
 *
 * PDFs (pdfkit) can draw PNG and JPEG only, so a WebP logo was left off every
 * report, invoice, statement and pay summary. Converting on the server would
 * need a native image library, which the arm64 cross-built image cannot
 * carry (lib/pdf/kit.ts), so the browser does it with a canvas, which keeps
 * transparency. A large image is scaled down until the PNG fits the 512 KB
 * limit; PNG and JPEG files pass through untouched.
 */
export const LOGO_LIMIT_BYTES = 512 * 1024;
const SIDES = [1024, 768, 512, 384];

export async function logoForUpload(file: File): Promise<File> {
  if (file.type !== 'image/webp' && !/\.webp$/i.test(file.name)) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    // Not an image the browser can read; the server says what is wrong.
    return file;
  }
  try {
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) return file;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob && blob.size <= LOGO_LIMIT_BYTES) {
        return new File([blob], file.name.replace(/\.webp$/i, '') + '.png', {
          type: 'image/png',
        });
      }
    }
    return file;
  } finally {
    bitmap.close();
  }
}
