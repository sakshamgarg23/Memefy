import { useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { communityStickers } from '../shared/media-catalog.mjs';
import type { Community } from './community';
import { CommunityIcon } from './CommunityIcon';

export type AvatarDraft = { avatar: string | null } | { photo: File };

export function AvatarPicker({ community, draft, onChange, disabled }: {
  community: Pick<Community, 'id' | 'name' | 'avatar'>;
  draft?: AvatarDraft;
  onChange: (value: AvatarDraft) => void;
  disabled: boolean;
}) {
  const [preview, setPreview] = useState<string>();
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const photo = draft && 'photo' in draft ? draft.photo : undefined;
  const avatar = draft ? ('avatar' in draft ? draft.avatar : null) : community.avatar;
  useEffect(() => {
    if (!photo) { setPreview(undefined); return; }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function select(avatar: string | null) {
    setError('');
    onChange({ avatar });
  }

  return <fieldset className="community-avatar-picker" disabled={disabled}>
    <legend>Community picture</legend>
    <div className="community-avatar-preview">
      <CommunityIcon {...community} avatar={avatar} preview={photo && preview} />
      <div className="community-avatar-controls">
        <button className="button" type="button" onClick={() => input.current?.click()}><ImagePlus size={17} aria-hidden="true" /> Upload image</button>
        <button className="text-button" type="button" aria-pressed={!photo && !avatar} onClick={() => select(null)}>Use initial</button>
        <p className="muted">JPG, PNG or WebP up to 2 MB</p>
      </div>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Choose community image" hidden
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          if (!file.size || file.size > 2 * 1024 * 1024) { setError('Choose an image up to 2 MB.'); return; }
          if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setError('Choose a JPG, PNG or WebP image.'); return; }
          setError('');
          onChange({ photo: file });
        }} />
    </div>
    <div className="community-sticker-options" role="group" aria-label="Choose a sticker">
      {communityStickers.map(({ id, label }) => <button className="community-sticker-option" type="button" key={id}
        aria-label={label} title={label} aria-pressed={avatar === 'sticker:' + id} onClick={() => select('sticker:' + id)}>
        <CommunityIcon id={community.id} name={label} avatar={'sticker:' + id} />
      </button>)}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </fieldset>;
}
