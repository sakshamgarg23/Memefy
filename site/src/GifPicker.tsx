import { useEffect, useState } from 'react';
import { klipyGifs, type KlipyGif } from './klipy';

export function GifPicker({ appKey, customerId, onSelect }: {
  appKey: string;
  customerId: string;
  onSelect: (gif: KlipyGif, query: string) => void;
}) {
  const [text, setText] = useState('');
  const [filter, setFilter] = useState({ query: '', page: 1 });
  const [result, setResult] = useState<{ gifs: KlipyGif[]; hasNext: boolean } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setResult(null);
    const params = new URLSearchParams({ customer_id: customerId, page: String(filter.page), per_page: '12' });
    if (filter.query) params.set('q', filter.query);
    klipyGifs(appKey, filter.query ? 'search' : 'trending', params, controller.signal)
      .then(setResult).catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [appKey, customerId, filter]);

  function search() {
    setFilter({ query: text.trim(), page: 1 });
  }

  return (
    <section className="gif-picker" aria-label="KLIPY GIF picker">
      <div className="gif-picker-search">
        <input aria-label="Search KLIPY" placeholder="Search KLIPY" value={text} maxLength={100}
          onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); search(); }
          }} />
        <button type="button" className="button" onClick={search}>Search</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!result && !error && <p role="status">Loading GIFs…</p>}
      {result?.gifs.length === 0 && <p>No GIFs found.</p>}
      {result && result.gifs.length > 0 && <div className="gif-grid">
        {result.gifs.map((gif) => <button key={gif.slug} type="button" aria-label={`Select ${gif.title}`}
          onClick={() => onSelect(gif, filter.query)}><img src={gif.preview} alt="" loading="lazy" /></button>)}
      </div>}
      <div className="gif-picker-footer">
        <small>Powered by KLIPY</small>
        {filter.page > 1 && <button className="button" type="button" disabled={!result && !error}
          onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Previous</button>}
        {result?.hasNext && <button className="button" type="button"
          onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Next</button>}
      </div>
    </section>
  );
}
