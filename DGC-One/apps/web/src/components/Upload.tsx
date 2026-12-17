import { UploadCloud, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { fmtBytes } from '../lib/format';
import { uploadFile, type Purpose, type UploadedFile } from '../lib/upload';
import { errMsg } from './ui';

/** Drag-and-drop area that also opens the system file picker on click or Enter. */
export function DropZone({
  accept,
  multiple,
  onFiles,
  children,
  compact,
}: {
  accept?: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  children?: ReactNode;
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => input.current?.click()}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}
      style={{
        border: `1.5px dashed ${over ? 'var(--brand)' : 'var(--border-strong)'}`,
        background: over ? 'var(--brand-tint)' : 'var(--surface-2)',
        borderRadius: 'var(--radius)',
        padding: compact ? 12 : 24,
        textAlign: 'center',
        cursor: 'pointer',
        color: 'var(--text-2)',
      }}
    >
      <UploadCloud size={compact ? 18 : 26} style={{ opacity: 0.7 }} />
      <div style={{ marginTop: 4 }}>{children ?? (multiple ? 'Drop files here or click to choose' : 'Drop a file here or click to choose')}</div>
      {accept && <div className="small muted">Accepted: {accept.replace(/\./g, '').split(',').join(', ')}</div>}
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </div>
  );
}

export interface UploadItem {
  key: string;
  file: File;
  progress: number;
  state: 'uploading' | 'done' | 'error';
  error?: string;
  result?: UploadedFile;
}

/** Runs uploads and tracks progress for display. */
export function useUploads(opts: { purpose: Purpose; projectId?: string | null }) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const update = (key: string, patch: Partial<UploadItem>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  async function start(file: File): Promise<UploadedFile | null> {
    const key = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`;
    setItems((l) => [...l, { key, file, progress: 0, state: 'uploading' }]);
    try {
      const result = await uploadFile(file, { ...opts, onProgress: (p) => update(key, { progress: p }) });
      update(key, { state: 'done', progress: 1, result });
      return result;
    } catch (e) {
      update(key, { state: 'error', error: errMsg(e) });
      return null;
    }
  }
  return { items, start, clear: () => setItems([]), remove: (key: string) => setItems((l) => l.filter((i) => i.key !== key)) };
}

export function UploadList({ items, onRemove }: { items: UploadItem[]; onRemove?: (key: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="list" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', marginTop: 8 }}>
      {items.map((i) => (
        <li key={i.key} style={{ alignItems: 'center' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="truncate">{i.file.name}</div>
            <div className="small muted">
              {fmtBytes(i.file.size)} ·{' '}
              {i.state === 'uploading' ? `${Math.round(i.progress * 100)}%` : i.state === 'done' ? 'Uploaded' : <span style={{ color: 'var(--danger)' }}>{i.error}</span>}
            </div>
            {i.state === 'uploading' && (
              <div className="progress" style={{ marginTop: 4 }}>
                <div className="bar" style={{ width: `${i.progress * 100}%` }} />
              </div>
            )}
          </div>
          {onRemove && i.state !== 'uploading' && (
            <button className="btn btn-sm btn-ghost btn-icon" onClick={() => onRemove(i.key)} aria-label="Remove">
              <X size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
