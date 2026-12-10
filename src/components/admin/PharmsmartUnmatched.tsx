import { useCallback, useEffect, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import { useConfirmStep } from '../ConfirmDialog';
import { isLocalPortalPreview } from '../../dev/localPortalPreview';
import { linkPharmsmartEntry, listPharmsmartUnmatched, type PharmsmartUnmatchedEntry } from '../../shared/api';
import { pharmsmartUnmatchedPreview, pharmsmartWhy } from './pharmsmartUnmatchedRows';
import './PharmsmartUnmatched.css';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * PharmSmart entries HHH couldn't match to a branch, usually because PharmSmart holds a
 * different GPhC. Linking saves PharmSmart's pharmacy key on the branch; from then on the
 * pharmacy gets in by its key. Shown only when something is waiting.
 */
export default function PharmsmartUnmatched({ organisations, onLinked }: { organisations: Array<{ id: string; name: string; gphcNumber: string }>; onLinked?: (message: string) => void }) {
  const [entries, setEntries] = useState<PharmsmartUnmatchedEntry[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { dialog, ask } = useConfirmStep();
  const organisationsRef = useRef(organisations);
  organisationsRef.current = organisations;

  // Read once when the page opens; the preview's sample needs a branch to suggest.
  const previewBranch = isLocalPortalPreview ? organisations[0]?.id ?? '' : '';
  const load = useCallback(async () => {
    try {
      const result = isLocalPortalPreview ? { entries: pharmsmartUnmatchedPreview(organisationsRef.current) } : await listPharmsmartUnmatched();
      setEntries(result.entries);
    } catch {
      setEntries([]);
    }
  }, []);
  useEffect(() => { void load(); }, [load, previewBranch]);

  if (!entries.length) return null;
  const branches = [...organisations].sort((a, b) => a.name.localeCompare(b.name));

  const link = (entry: PharmsmartUnmatchedEntry) => {
    const organisationId = choice[entry.pharmacyKey] ?? entry.suggestion?.organisationId ?? '';
    const branch = branches.find(candidate => candidate.id === organisationId);
    if (!branch) return;
    const from = entry.pharmacyName ? `“${entry.pharmacyName}”` : 'this PharmSmart pharmacy';
    ask({
      title: 'Are you sure?',
      body: `This will link ${from} on PharmSmart to ${branch.name}. Anyone from that PharmSmart pharmacy will then sign in to ${branch.name}'s workspace. Only an engineer can undo it.`,
      confirmLabel: 'Continue',
      closeLabel: 'Close',
      icon: Link2,
      onConfirm: () => {
        setBusyKey(entry.pharmacyKey);
        setError(null);
        void (async () => {
          try {
            if (!isLocalPortalPreview) await linkPharmsmartEntry({ pharmacyKey: entry.pharmacyKey, organisationId: branch.id });
            setEntries(current => current.filter(candidate => candidate.pharmacyKey !== entry.pharmacyKey));
            onLinked?.(`${branch.name} is linked to PharmSmart. Their next PharmSmart sign-in goes straight in.`);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'The link could not be saved.');
          } finally {
            setBusyKey(null);
          }
        })();
      },
    });
  };

  return (
    <section className="pharmsmart-unmatched" aria-labelledby="pharmsmart-unmatched-title">
      <header>
        <span className="pharmsmart-unmatched__icon" aria-hidden="true"><Link2 size={16} /></span>
        <div>
          <h3 id="pharmsmart-unmatched-title">PharmSmart Sign-ins HHH Couldn&rsquo;t Match <strong>{entries.length}</strong></h3>
          <p>These pharmacies came from PharmSmart, but their GPhC on PharmSmart doesn&rsquo;t match a branch here, so they saw the Welcome page. Pick their branch and link it once; after that they sign in by PharmSmart&rsquo;s key, whatever GPhC PharmSmart sends.</p>
        </div>
      </header>
      {error ? <p className="pharmsmart-unmatched__error" role="alert">{error}</p> : null}
      <ul>
        {entries.map(entry => {
          const selected = choice[entry.pharmacyKey] ?? entry.suggestion?.organisationId ?? '';
          const why = entry.suggestion && selected === entry.suggestion.organisationId ? pharmsmartWhy(entry.suggestion.why) : null;
          return (
            <li key={entry.pharmacyKey}>
              <div className="pharmsmart-unmatched__sent">
                <strong>{entry.pharmacyName ?? 'Name not recorded'}</strong>
                <span>GPhC on PharmSmart: <b>{entry.gphcNumber ?? 'not recorded'}</b>{entry.odsCode ? ` · ODS ${entry.odsCode}` : ''}{entry.postcode ? ` · ${entry.postcode}` : ''}</span>
                <small>Last tried {when(entry.lastSeenAt)} · {entry.attempts} attempt{entry.attempts === 1 ? '' : 's'} by {entry.people} {entry.people === 1 ? 'person' : 'people'}</small>
              </div>
              <label className="pharmsmart-unmatched__pick">
                <span>Their branch on HHH</span>
                <select className="input" value={selected} onChange={event => setChoice(current => ({ ...current, [entry.pharmacyKey]: event.target.value }))} disabled={busyKey !== null}>
                  <option value="">Choose a branch…</option>
                  {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name} · GPhC {branch.gphcNumber}</option>)}
                </select>
                {why ? <small>Suggested: {why}</small> : null}
              </label>
              <button type="button" className="btn btn-sm btn-primary" disabled={!selected || busyKey !== null} onClick={() => link(entry)}>
                {busyKey === entry.pharmacyKey ? 'Linking…' : 'Link to Branch'}
              </button>
            </li>
          );
        })}
      </ul>
      {dialog}
    </section>
  );
}
