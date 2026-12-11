import { useEffect, useState } from 'react';
import { describeApiError, getAdminGoLiveChecklist } from '../../shared/api';
import { CHECKLIST_GROUPS, ownerLabel, sectionSummary, type GoLiveChecklist, type GoLiveChecklistItem } from '../../shared/goLiveChecklist';
import { formatRequestDate } from './requestFormat';
import '../../components/GoLiveChecklist.css';

const GROUP_TITLE = Object.fromEntries(CHECKLIST_GROUPS.map(entry => [entry.group, entry.title]));

function statusCell(item: GoLiveChecklistItem) {
  if (item.done) return `Done${item.doneAt ? ` ${formatRequestDate(item.doneAt)}` : ''}`;
  if (item.status) return `${item.status}${item.statusAt ? ` since ${formatRequestDate(item.statusAt)}` : ''}`;
  return item.link === 'worldpay_form' ? 'Not started' : 'Open';
}

function tickedByCell(item: GoLiveChecklistItem) {
  if (item.tickedAt) {
    const who = item.tickedByName || item.tickedByUid || 'Unknown';
    // The demo item's record is its first opening, never unticked.
    if (item.kind === 'auto') return `First opened by ${who}, ${formatRequestDate(item.tickedAt)}`;
    return `${who}, ${formatRequestDate(item.tickedAt)}${item.done ? '' : ' (unticked)'}`;
  }
  return item.kind === 'auto' ? 'Automatic' : '—';
}

/**
 * Admin view of a branch's go-live checklist (2.5): completion per section, and every
 * item with who ticked it and when. Read-only: the pharmacy ticks its own items.
 */
export function GoLiveChecklistCard({ organisationId }: { organisationId: string }) {
  const [checklist, setChecklist] = useState<GoLiveChecklist | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setChecklist(null);
    setError(null);
    getAdminGoLiveChecklist(organisationId)
      .then(view => { if (!cancelled) setChecklist(view); })
      .catch(reason => { if (!cancelled) setError(describeApiError(reason, 'The go-live checklist could not be loaded.')); });
    return () => { cancelled = true; };
  }, [organisationId]);

  return (
    <section className="pharmacy-summary__card go-live-admin" aria-labelledby="go-live-admin-title">
      <header>
        <h3 id="go-live-admin-title">Go-Live Checklist</h3>
        {checklist ? (
          <span className="go-live-admin__percents">
            {(['required', 'optional'] as const).map(section => {
              const summary = sectionSummary(checklist, section);
              return <span key={section} className={`pharmacy-summary__state is-${summary.percent === 100 ? 'ok' : 'wait'}`}>{section === 'required' ? 'Required' : 'Optional'} {summary.percent}%</span>;
            })}
          </span>
        ) : null}
      </header>
      {error ? <p className="go-live-checklist__error" role="alert">{error}</p> : null}
      {!checklist && !error ? <p className="go-live-checklist__loading">Loading…</p> : null}
      {checklist ? (
        <table className="go-live-admin__table">
          <thead>
            <tr><th scope="col">Item</th><th scope="col">Owner</th><th scope="col">Status</th><th scope="col">Ticked By</th></tr>
          </thead>
          <tbody>
            {checklist.items.map(item => (
              <tr key={item.key} className={item.done ? 'is-done' : undefined}>
                <td>
                  <small>{item.section === 'required' ? 'Required' : 'Optional'} · {GROUP_TITLE[item.group] ?? ''}</small>
                  {item.label}
                </td>
                <td>{ownerLabel(item.owners)}</td>
                <td>{statusCell(item)}</td>
                <td>{tickedByCell(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
