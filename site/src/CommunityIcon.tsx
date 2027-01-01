import { useState } from 'react';
import { communityStickers } from '../shared/media-catalog.mjs';
import type { Community } from './community';

export function CommunityIcon({ id, name, avatar, preview }: Pick<Community, 'id' | 'name' | 'avatar'> & { preview?: string }) {
  const [failed, setFailed] = useState<string>();
  const image = preview || (avatar?.startsWith('photo:') ? '/api/community-avatars/' + avatar.slice(6) : undefined);
  const sticker = communityStickers.findIndex(item => avatar === 'sticker:' + item.id);

  return <span aria-hidden="true" className={'community-icon tone-' + id}>
    {image && image !== failed
      ? <img src={image} alt="" onError={() => setFailed(image)} />
      : sticker >= 0
        ? <span className="community-sticker" style={{ backgroundPosition: (sticker % 4) * 100 / 3 + '% ' + Math.floor(sticker / 4) * 100 + '%' }} />
        : name.trim().charAt(0).toUpperCase() || '?'}
  </span>;
}
