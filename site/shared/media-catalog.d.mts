export const communityStickers: readonly { id: string; label: string }[];
export const reactionGifs: readonly { slug: string; title: string; preview: string; image: string }[];
export function findReactionGif(slug: string | null | undefined): (typeof reactionGifs)[number] | undefined;
