const changelogContent = document.querySelector('#changelogContent');
const changelogStatus = document.querySelector('#changelogStatus');

async function loadChangelog() {
  try {
    const response = await fetch('/api/changelog', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const changelog = await response.json();
    if (typeof changelog.html !== 'string' || !changelog.html.trim()) {
      throw new Error('The release notes are empty or invalid.');
    }
    changelogContent.innerHTML = changelog.html;
    changelogContent.classList.remove('hidden');
    changelogStatus.textContent = '';
  } catch (error) {
    console.error('Could not load the changelog:', error);
    changelogStatus.textContent = `Could not load release notes. ${error.message}`;
  } finally {
    changelogContent.setAttribute('aria-busy', 'false');
  }
}

void loadChangelog();
