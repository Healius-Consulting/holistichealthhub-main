/**
 * Opens a document in a new browser tab. The tab is opened at once, inside the click, so
 * pop-up blockers allow it, then pointed at the document once it has loaded. If the
 * browser still blocked it, the URL comes back with `blocked` so the page can offer a link.
 */
export async function openInNewTab(load: () => Promise<string>): Promise<{ url: string; blocked: boolean }> {
  const tab = typeof window === 'undefined' ? null : window.open('', '_blank');
  if (tab) {
    try {
      tab.document.title = 'Opening…';
      tab.document.body.textContent = 'Opening the document…';
    } catch {
      // Not ours to write to: it still navigates below.
    }
  }
  let url: string;
  try {
    url = await load();
  } catch (error) {
    tab?.close();
    throw error;
  }
  // Blob URLs are kept for a while so the tab, a reload of it, or a blocked-tab link still works.
  if (url.startsWith('blob:')) window.setTimeout(() => URL.revokeObjectURL(url), 30 * 60 * 1000);
  if (tab && !tab.closed) {
    tab.location.replace(url);
    return { url, blocked: false };
  }
  return { url, blocked: true };
}
