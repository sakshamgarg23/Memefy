import type { ReactNode } from 'react';

export function LoadingSkeleton({ label, className, children }: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return <>
    <span className="skeleton-status" role="status">{label}</span>
    <div className={className} aria-hidden="true">{children}</div>
  </>;
}

export function PostSkeleton({ detail = false }: { detail?: boolean }) {
  return <div className={detail ? 'post-page' : 'post'}>
    <div className="post-head">
      <span className="skeleton skeleton-avatar" />
      <div className="skeleton-lines">
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-line" />
      </div>
    </div>
    <div className="skeleton skeleton-title" />
    <div className={`skeleton skeleton-media${detail ? ' skeleton-media-detail' : ''}`} />
    <div className={detail ? 'post-actions post-detail-actions' : 'post-actions'}>
      {[0, 1].map(group => <div className="post-actions-group" key={group}>
        <span className="skeleton skeleton-action" />
        <span className="skeleton skeleton-action" />
      </div>)}
    </div>
  </div>;
}
