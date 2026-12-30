const portraits = 32;

const backdrops = [
  '#d3e7b2', '#d0c6e8', '#e9baa9', '#bbdfe7', '#f3db9c', '#afd3c4',
  '#e5c0d5', '#b9c4ef', '#efcda4', '#c7deed', '#dde2ac', '#d7ced8',
  '#e9d6bd', '#d8b9aa', '#b9dfcc', '#d1bde6', '#f0c3c7', '#cad7a7',
  '#f2d9bf', '#abcbd9', '#d3c0b4', '#e7c0e4', '#bcc9a9', '#c8d6f2',
] as const;

const rimColors = [
  '#557940', '#76589b', '#ad603d', '#407b8a', '#9b742a', '#357b64',
  '#9c4e70', '#4f64a4', '#b35a60', '#776552', '#617557', '#776b8c',
] as const;

const backgrounds = ['solid', 'sunlit', 'spotlight', 'stripe', 'grid', 'split'] as const;
const rims = ['solid', 'double', 'dashed', 'dotted'] as const;

// Keep the first pack's ordering stable so returning users keep the same portrait and colors.
export const avatarPackSize = portraits * backdrops.length * rimColors.length * backgrounds.length * rims.length;

export function profileAvatarStyle(avatarId: string) {
  const serial = BigInt(avatarId) - 1n;
  const capacity = BigInt(avatarPackSize);
  // This stride is coprime to the pack size, so it mixes nearby IDs without creating collisions.
  let slot = Number((serial * 104729n) % capacity);
  const portrait = slot % portraits;
  slot = Math.floor(slot / portraits);
  const backdrop = backdrops[slot % backdrops.length]!;
  slot = Math.floor(slot / backdrops.length);
  const rimColor = rimColors[slot % rimColors.length]!;
  slot = Math.floor(slot / rimColors.length);
  const background = backgrounds[slot % backgrounds.length]!;
  const rim = rims[Math.floor(slot / backgrounds.length)]!;
  const series = serial / capacity;

  return { portrait, backdrop, rimColor, background, rim, series: series > 0n ? series.toString(36).toUpperCase() : null };
}
