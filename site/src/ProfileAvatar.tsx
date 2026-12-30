import type { CSSProperties } from 'react';
import { profileAvatarStyle } from './profile-avatar';

export function ProfileAvatar({ id }: { id: string }) {
  const { portrait, backdrop, rimColor, background, rim, series } = profileAvatarStyle(id);
  const column = portrait % 4;
  const row = Math.floor((portrait % 16) / 4);
  const style = {
    '--avatar-backdrop': backdrop,
    '--avatar-rim': rimColor,
    '--avatar-x': `${column * 100 / 3}%`,
    '--avatar-y': `${row * 100 / 3}%`,
  } as CSSProperties;

  return <span className="profile-avatar" style={style} data-backdrop={background} data-rim={rim} aria-hidden="true">
    <span className="profile-avatar-photo" data-sheet={portrait < 16 ? 'a' : 'b'} />
    {series && <span className="profile-avatar-series">{series}</span>}
  </span>;
}
