import { useEffect, useState } from 'react';
import { getPharmacySubprocessors, type PharmacySubprocessors as SubprocessorList } from '../shared/api';
import './PharmacySubprocessors.css';

function formatDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Brief 2.4: the sub-processors HHH uses, read-only, once admin has published the list. */
export default function PharmacySubprocessors() {
  const [list, setList] = useState<SubprocessorList | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    getPharmacySubprocessors()
      .then(result => { if (live) setList(result); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  const updated = formatDate(list?.updatedAt ?? null);

  return (
    <div className="page-body pharmacy-subprocessors">
      <section className="card pharmacy-subprocessors__card" aria-labelledby="pharmacy-subprocessors-title">
        <header>
          <h2 id="pharmacy-subprocessors-title">Sub-Processors</h2>
          <p>The companies Holistic Health Hub uses to run the platform, what each one does and where it holds data.</p>
          {updated ? <p className="pharmacy-subprocessors__updated">Last updated {updated}</p> : null}
        </header>
        {failed ? (
          <p className="pharmacy-subprocessors__empty" role="status">The sub-processors list is not available at the moment.</p>
        ) : !list ? (
          <p className="pharmacy-subprocessors__empty" role="status">Loading…</p>
        ) : (
          <div className="pharmacy-subprocessors__table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Sub-Processor</th>
                  <th scope="col">Purpose</th>
                  <th scope="col">Data Location</th>
                </tr>
              </thead>
              <tbody>
                {list.entries.map((entry, index) => (
                  <tr key={`${entry.name}-${index}`}>
                    <td className="font-semibold">{entry.name}</td>
                    <td>{entry.purpose}</td>
                    <td>{entry.dataLocation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
