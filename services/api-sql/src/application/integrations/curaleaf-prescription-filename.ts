const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/tiff': 'tiff',
};

/**
 * The filename a prescription copy carries when it is sent to Curaleaf. Never the
 * uploader's own filename, which can name the patient ("JohnSmith_rx.pdf"): only the
 * file id and an extension taken from the content type.
 */
export function curaleafPrescriptionFilename(fileId: string, contentType: string | null | undefined): string {
  const type = String(contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const extension = EXTENSIONS[type] ?? 'bin';
  const id = String(fileId).replace(/[^A-Za-z0-9-]/g, '');
  return `prescription-${id || 'copy'}.${extension}`;
}
