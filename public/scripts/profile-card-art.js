(() => {
  const form = document.querySelector('#profileCardArtForm');
  const file = document.querySelector('#profileCardArtFile');
  const reset = document.querySelector('#profileCardArtReset');
  const status = document.querySelector('#profileCardArtStatus');
  const review = document.querySelector('#profileCardArtReview');
  const preview = document.querySelector('#profileCardArtPreview');
  const previewStatus = document.querySelector('#profileCardPreviewStatus');
  const api = '/api/profile-card-art';
  const maxBytes = 10 * 1024 * 1024;
  let saving = false;
  let requestNumber = 0;
  let previewUrl = null;
  let previewAbort = null;

  function showPreview(url) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = url.startsWith('blob:') ? url : null;
    preview.src = url;
    preview.classList.remove('hidden');
  }

  async function responseData(response) {
    if (response.status === 413) throw new Error('Image must be no larger than 10 MB.');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  window.loadProfileCardArt = async () => {
    if (saving) return;
    if (previewAbort) previewAbort.abort();
    const request = ++requestNumber;
    status.textContent = 'Loading artwork settings…';
    try {
      const data = await responseData(await fetch(`${api}/me`, { cache: 'no-store' }));
      if (request !== requestNumber) return;
      review.classList.toggle('hidden', !data.moderator);
      form.querySelector('button[type="submit"]').disabled = !data.uploadsAvailable;
      const kind = data.status === 'pending' ? 'pending' : 'active';
      showPreview(`${api}/me/card?kind=${kind}`);
      previewStatus.textContent = kind === 'pending'
        ? 'Previewing your pending artwork; it is not public until approved.'
        : 'Previewing your current Discord card.';
      const messages = {
        none: 'Using the default card.',
        pending: 'Artwork is awaiting moderator review.',
        approved: 'Your artwork has been approved.',
        rejected: 'Your latest upload was rejected. You can submit another.',
      };
      status.textContent = `${messages[data.status] || 'Unknown artwork status.'}${data.approved && data.status !== 'approved' ? ' Your previously approved artwork is still active.' : ''}${!data.uploadsAvailable ? ' Uploads are unavailable until moderation is configured.' : ''}`;
      if (file.files[0]) void previewSelected();
    } catch (error) {
      if (request === requestNumber) status.textContent = `Could not load artwork settings. ${error.message}`;
    }
  };

  async function previewSelected() {
    if (saving) return;
    if (previewAbort) previewAbort.abort();
    const request = ++requestNumber;
    const selected = file.files[0];
    if (!selected) {
      void window.loadProfileCardArt();
      return;
    }
    if (selected.size > maxBytes) {
      previewStatus.textContent = 'Image must be no larger than 10 MB.';
      return;
    }
    previewAbort = new AbortController();
    previewStatus.textContent = 'Rendering preview…';
    try {
      const response = await fetch(`${api}/me/card`, {
        method: 'POST', headers: { 'Content-Type': selected.type || 'application/octet-stream', 'X-Requested-With': 'XMLHttpRequest' },
        body: selected, signal: previewAbort.signal,
      });
      if (!response.ok) await responseData(response);
      const blob = await response.blob();
      if (request !== requestNumber) return;
      showPreview(URL.createObjectURL(blob));
      previewStatus.textContent = 'Preview only. Submit the artwork for review to use it on your card.';
    } catch (error) {
      if (request === requestNumber && error.name !== 'AbortError') previewStatus.textContent = `Could not render preview. ${error.message}`;
    }
  }
  file.addEventListener('change', previewSelected);

  preview.addEventListener('error', () => {
    previewStatus.textContent = 'Could not load the card preview. Please try again.';
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving) return;
    const selected = file.files[0];
    if (!selected) return;
    if (selected.size > maxBytes) {
      status.textContent = 'Image must be no larger than 10 MB.';
      return;
    }
    const button = form.querySelector('button[type="submit"]');
    saving = true;
    if (previewAbort) previewAbort.abort();
    requestNumber++;
    button.disabled = true;
    reset.disabled = true;
    status.textContent = 'Submitting artwork…';
    try {
      await responseData(await fetch(`${api}/me`, {
        method: 'PUT', headers: { 'Content-Type': selected.type || 'application/octet-stream', 'X-Requested-With': 'XMLHttpRequest' }, body: selected,
      }));
      file.value = '';
      saving = false;
      await window.loadProfileCardArt();
    } catch (error) {
      status.textContent = `Could not submit artwork. ${error.message}`;
      button.disabled = false;
    } finally {
      saving = false;
      reset.disabled = false;
    }
  });

  reset.addEventListener('click', async () => {
    if (saving) return;
    if (!window.confirm('Remove your approved artwork and cancel any pending submission?')) return;
    saving = true;
    if (previewAbort) previewAbort.abort();
    requestNumber++;
    reset.disabled = true;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await responseData(await fetch(`${api}/me`, { method: 'DELETE', headers: { 'X-Requested-With': 'XMLHttpRequest' } }));
      file.value = '';
      saving = false;
      await window.loadProfileCardArt();
    } catch (error) {
      status.textContent = `Could not reset artwork. ${error.message}`;
      button.disabled = false;
    } finally {
      saving = false;
      reset.disabled = false;
    }
  });
})();
