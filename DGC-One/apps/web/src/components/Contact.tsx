import { Mail, MessageSquare, Phone } from 'lucide-react';

/** Digits and a leading + only, for tel: / sms: links. Keeps "ext" out of the dialled number. */
export function dialable(n: string | null | undefined): string | null {
  if (!n) return null;
  const main = n.split(/x|ext/i)[0] ?? '';
  const d = main.replace(/[^\d+]/g, '');
  return d.replace(/\D/g, '').length >= 7 ? d : null;
}

/**
 * Tap-to-call, text and email buttons for a person. Each button opens the device's own phone,
 * messages or mail app, so nothing is sent through DGC One. Missing numbers simply hide a button.
 */
export function ContactActions({ name, phone, mobile, email, size = 'sm' }: { name: string; phone?: string | null; mobile?: string | null; email?: string | null; size?: 'sm' | 'md' }) {
  const call = dialable(mobile) ?? dialable(phone);
  const text = dialable(mobile);
  const cls = `btn btn-ghost btn-icon ${size === 'sm' ? 'btn-sm' : ''}`;
  const icon = size === 'sm' ? 14 : 16;
  if (!call && !text && !email) return <span className="muted small">—</span>;
  return (
    <span className="contact-actions" onClick={(e) => e.stopPropagation()}>
      {call && (
        <a className={cls} href={`tel:${call}`} title={`Call ${name} · ${mobile || phone}`} aria-label={`Call ${name}`}>
          <Phone size={icon} />
        </a>
      )}
      {text && (
        <a className={cls} href={`sms:${text}`} title={`Text ${name} · ${mobile}`} aria-label={`Text ${name}`}>
          <MessageSquare size={icon} />
        </a>
      )}
      {email && (
        <a className={cls} href={`mailto:${email}`} title={`Email ${name} · ${email}`} aria-label={`Email ${name}`}>
          <Mail size={icon} />
        </a>
      )}
    </span>
  );
}

/** Plain-text contact lines (number / address as links) for detail views. */
export function ContactLines({ phone, mobile, email }: { phone?: string | null; mobile?: string | null; email?: string | null }) {
  return (
    <div className="small contact-lines">
      {mobile && <div><a href={`tel:${dialable(mobile) ?? ''}`}>{mobile}</a> <span className="muted">mobile</span></div>}
      {phone && <div><a href={`tel:${dialable(phone) ?? ''}`}>{phone}</a> <span className="muted">{mobile ? 'office' : 'phone'}</span></div>}
      {email && <div className="truncate"><a href={`mailto:${email}`}>{email}</a></div>}
    </div>
  );
}
