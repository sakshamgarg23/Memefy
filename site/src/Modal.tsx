import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';

export function Modal({ title, onClose, className = '', focusTitle = false, mark, children }: {
  title: string;
  onClose: () => void;
  className?: string;
  focusTitle?: boolean;
  mark?: ReactNode;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    if (focusTitle) heading.current?.focus({ preventScroll: true });
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [focusTitle]);

  return createPortal(
    <dialog
      ref={dialog}
      className={`modal ${className}`}
      aria-labelledby={titleId}
      data-clarity-mask="true"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="modal-content">
        <div className="modal-header">
          {mark}
          <h2 ref={heading} id={titleId} tabIndex={focusTitle ? -1 : undefined}>{title}</h2>
          <button className="icon-button" type="button" aria-label="Close" onClick={onClose}><X size={22} aria-hidden="true" /></button>
        </div>
        {children}
      </div>
    </dialog>, document.body
  );
}
