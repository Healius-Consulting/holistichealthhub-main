import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ImageIcon, ImagePlus, LoaderCircle, Trash2 } from 'lucide-react';
import { describeApiError, getOwnLogo, removeOwnLogo, uploadOwnLogo } from '../shared/api';
import { EMAIL_LOGO_SPEC, normalisePharmacyLogo } from '../utils/pharmacyLogo';

/**
 * The pharmacy's own logo, in Settings → Organisation beside Brand and Website, laid out
 * like the cards around it. It heads the pharmacy's patient emails and goes on its poster
 * pack; without one, both use the pharmacy's name. HHH admin can still set it too, from
 * the pharmacy's admin page.
 *
 * `sandbox` (Demo mode or local preview) never touches the server: the chosen logo is
 * shown for this visit only.
 */
export default function PharmacyLogoCard({
  pharmacyName,
  initialUrl,
  sandbox,
  onChange,
  notify,
}: {
  pharmacyName: string;
  initialUrl: string | null;
  sandbox: boolean;
  onChange: (url: string | null) => void;
  notify: (message: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(initialUrl);
  const [loading, setLoading] = useState(!sandbox);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const show = (next: string | null) => {
    setUrl(next);
    onChangeRef.current(next);
  };

  useEffect(() => {
    if (sandbox) return;
    let cancelled = false;
    getOwnLogo()
      .then(view => { if (!cancelled) show(view.emailLogoUrl); })
      .catch(() => { if (!cancelled) setError('Your logo could not be loaded.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [sandbox]);

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const prepared = await normalisePharmacyLogo(file);
      if (sandbox) {
        show(URL.createObjectURL(prepared));
        notify('Logo shown for this demo only. Nothing was uploaded.');
      } else {
        show((await uploadOwnLogo(prepared)).emailLogoUrl);
        notify('Logo saved. It is now on your patient emails and your poster pack.');
      }
    } catch (cause) {
      setError(describeApiError(cause, 'The logo could not be saved. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!sandbox) await removeOwnLogo();
      show(null);
      notify(sandbox ? 'Logo removed for this demo only.' : 'Logo removed. Your pharmacy name is used instead.');
    } catch (cause) {
      setError(describeApiError(cause, 'The logo could not be removed. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  const idle = !busy && !loading;
  return (
    <section className="pharmacy-details__card pharmacy-logo" aria-labelledby="settings-card-logo">
      <header>
        <span className="pharmacy-details__icon" aria-hidden="true"><ImageIcon size={16} /></span>
        <h4 id="settings-card-logo">Logo</h4>
        <span className="pharmacy-logo__actions">
          {url ? (
            <button className="btn btn-sm" type="button" disabled={!idle} aria-label={idle ? 'Remove logo' : undefined} onClick={() => void remove()}>
              <Trash2 size={13} /> Remove
            </button>
          ) : null}
          <button className="btn btn-sm" type="button" disabled={!idle} aria-label={idle ? (url ? 'Replace logo' : 'Upload logo') : undefined} onClick={() => input.current?.click()}>
            <ImagePlus size={13} /> {busy ? 'Saving…' : url ? 'Replace' : 'Upload'}
          </button>
        </span>
      </header>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => void choose(event)} />
      <dl className="pharmacy-details__list">
        <div className="pharmacy-details__row">
          <dt>Current logo</dt>
          <dd>
            <span className="pharmacy-logo__preview" aria-live="polite">
              {loading
                ? <LoaderCircle size={16} className="spin" aria-label="Loading your logo" />
                : url
                  ? <img src={url} alt={`${pharmacyName} logo`} />
                  : <strong>{pharmacyName}</strong>}
            </span>
            {loading ? null : <small>{url ? 'Heads your patient emails, poster and leaflet.' : 'None yet, so your pharmacy name is used.'}</small>}
          </dd>
        </div>
        <div className="pharmacy-details__row">
          <dt>File</dt>
          <dd>PNG, JPEG or WebP<small>Fitted to {EMAIL_LOGO_SPEC.assetWidth} × {EMAIL_LOGO_SPEC.assetHeight} pixels for you.</small></dd>
        </div>
      </dl>
      {error ? <p className="pharmacy-details__error" role="alert">{error}</p> : null}
    </section>
  );
}
