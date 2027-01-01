import sharp from 'sharp';

export async function imageRenditions(bytes: Buffer) {
  const source = sharp(bytes, { limitInputPixels: 40_000_000, animated: false });
  const metadata = await source.metadata();
  if (!metadata.width || !metadata.height) throw Error('Image dimensions unavailable.');
  const rotated = (metadata.orientation ?? 1) >= 5;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  if ((metadata.pages ?? 1) > 1) return { width, height: metadata.pageHeight ?? height, animated: true, variants: [] };
  const widths = [...new Set([480, 800, 1200].map(size => Math.min(width, size)))];
  const variants = [];
  // Sequential encoding bounds memory and CPU on small serverless instances.
  for (const size of widths) {
    const { data, info } = await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate()
      .resize({ width: size, withoutEnlargement: true }).webp({ quality: 88, effort: 4 }).toBuffer({ resolveWithObject: true });
    if (data.length < bytes.length) variants.push({ bytes: data, width: info.width, height: info.height });
  }
  return { width, height, animated: false, variants };
}
