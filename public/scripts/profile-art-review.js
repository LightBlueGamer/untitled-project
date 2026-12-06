(() => {
  const api = '/api/profile-card-art';
  const status = document.querySelector('#reviewStatus');
  const list = document.querySelector('#reviewList');

  async function responseData(response) {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }

  async function load() {
    try {
      const data = await responseData(await fetch(`${api}/review`, { cache: 'no-store' }));
      list.replaceChildren();
      status.textContent = data.submissions.length ? `${data.submissions.length} pending submission(s).` : 'No pending submissions.';
      for (const submission of data.submissions) {
        const section = document.createElement('section');
        const label = document.createElement('p');
        label.textContent = `Discord user ${submission.user_id} · Submitted ${new Date(submission.submitted_at).toLocaleString()}`;
        const image = document.createElement('img');
        image.src = `${api}/review/${encodeURIComponent(submission.pending_id)}/image`;
        image.alt = `Submitted profile artwork for Discord user ${submission.user_id}`;
        image.style.maxWidth = '100%';
        image.style.display = 'block';
        let imageLoaded = false;
        let busy = false;
        image.addEventListener('load', () => {
          imageLoaded = true;
          const approve = section.querySelector('button[data-decision="approve"]');
          if (approve && !busy) approve.disabled = false;
        });
        image.addEventListener('error', () => {
          status.textContent = 'An artwork preview could not be loaded. Refresh the queue before approving it.';
        });
        section.append(label, image);
        for (const decision of ['approve', 'reject']) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'btn';
          button.dataset.decision = decision;
          button.disabled = decision === 'approve' && !imageLoaded;
          button.textContent = decision === 'approve' ? 'Approve' : 'Reject';
          button.addEventListener('click', async () => {
            busy = true;
            for (const control of section.querySelectorAll('button')) control.disabled = true;
            try {
              await responseData(await fetch(`${api}/review/${encodeURIComponent(submission.pending_id)}/${decision}`, {
                method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' },
              }));
              await load();
            } catch (error) {
              busy = false;
              status.textContent = `Could not ${decision} artwork. ${error.message}`;
              for (const control of section.querySelectorAll('button')) {
                control.disabled = control.dataset.decision === 'approve' && !imageLoaded;
              }
            }
          });
          section.append(button);
        }
        list.append(section);
      }
    } catch (error) {
      status.textContent = `Could not load review queue. ${error.message}`;
    }
  }

  document.querySelector('#revokeArtForm').addEventListener('submit', async event => {
    event.preventDefault();
    const id = document.querySelector('#revokeArtUser').value;
    if (!window.confirm(`Remove approved artwork for Discord user ${id}?`)) return;
    try {
      await responseData(await fetch(`${api}/review/approved/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: { 'X-Requested-With': 'XMLHttpRequest' },
      }));
      status.textContent = `Approved artwork removed for ${id}.`;
    } catch (error) {
      status.textContent = `Could not remove artwork. ${error.message}`;
    }
  });
  void load();
})();
