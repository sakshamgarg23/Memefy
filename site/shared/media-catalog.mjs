export const communityStickers = [
  { id: 'side-eye-cat', label: 'Side-eye cat' },
  { id: 'selfie-dog', label: 'Dog in sunglasses' },
  { id: 'exam-paper', label: 'Crumpled exam paper' },
  { id: 'alarm-clock', label: 'Alarm clock' },
  { id: 'cricket-ball', label: 'Cricket ball' },
  { id: 'scooter', label: 'Retro scooter' },
  { id: 'chai', label: 'Cup of chai' },
  { id: 'headphones', label: 'Headphones' },
];

export const reactionGifs = [
  { id: 'bruh', title: 'Bruh' },
  { id: 'lol', title: 'LOL' },
  { id: 'nice', title: 'Nice' },
  { id: 'nope', title: 'Nope' },
  { id: 'wait', title: 'Wait, what?' },
  { id: 'felt-that', title: 'Felt that' },
].map(({ id, title }) => ({
  slug: `memeify-${id}`, title, preview: `/reactions/${id}.webp`, image: `/reactions/${id}.gif`,
}));

export function findReactionGif(slug) {
  return reactionGifs.find(gif => gif.slug === slug);
}
