(() => {
  const people = document.querySelector('#creditsPeople');
  const status = document.querySelector('#creditsStatus');
  const artStatus = document.querySelector('#creditsArtStatus');
  const top = document.querySelector('#creditsArtTop');
  const left = document.querySelector('#creditsArtLeft');
  const right = document.querySelector('#creditsArtRight');
  const bottom = document.querySelector('#creditsArtBottom');
  const shuffle = document.querySelector('#creditsShuffle');
  let artwork = [];

  function showPeople(entries) {
    people.replaceChildren();
    for (const entry of entries) {
      const card = document.createElement('article');
      card.className = 'credits-card';
      const role = document.createElement('p');
      role.className = 'credits-card-role';
      role.textContent = entry.role;
      const identity = document.createElement('div');
      identity.className = 'credits-card-identity';
      const avatar = document.createElement('div');
      avatar.className = 'credits-avatar';
      if (entry.role === 'Artist' || entry.role === 'Developer') {
        const img = document.createElement('img');
        img.src = entry.role === 'Artist' ? '/api/credits/artist-badge' : '/api/credits/developer-badge';
        img.alt = `${entry.role} badge`;
        avatar.append(img);
      } else if (entry.profile) {
        const img = document.createElement('img');
        img.src = entry.profile.avatarUrl;
        img.alt = '';
        img.width = 80;
        img.height = 80;
        img.addEventListener('error', () => {
          img.remove();
          avatar.textContent = '✦';
          avatar.setAttribute('aria-label', 'Discord avatar unavailable');
        });
          avatar.append(img);
      } else {
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = '✦';
      }
      const details = document.createElement('div');
      const name = document.createElement('h2');
      name.textContent = entry.role === 'Artist' ? 'Lexi'
        : entry.profile?.displayName || (entry.configured ? 'Profile unavailable' : 'Not configured');
      const username = document.createElement('p');
      username.textContent = entry.profile ? entry.profile.username ? `@${entry.profile.username}` : 'Discord username hidden'
        : entry.configured ? 'Discord profile could not be loaded.' : `${entry.role} credit is not configured.`;
      details.append(name, username);
      identity.append(avatar, details);
      card.append(role, identity);
      if (/^\/profile\?id=\d{15,20}$/.test(entry.profileUrl || '')) {
        const link = document.createElement('a');
        link.className = 'credits-profile-link';
        link.href = entry.profileUrl;
        link.textContent = 'View player profile →';
        link.setAttribute('aria-label', `View ${name.textContent}'s player profile`);
        card.append(link);
      }
      people.append(card);
    }
  }

  function showArtwork() {
    const shuffled = [...artwork];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    for (const gallery of [top, left, right, bottom]) gallery.replaceChildren();
    const slots = [top, bottom, top, bottom, top, bottom, left, right, left, right,
      top, bottom, top, bottom, top, bottom];
    for (const [index, art] of shuffled.slice(0, slots.length).entries()) {
      const link = document.createElement('a');
      link.className = `credits-art-item credits-art-scatter-${Math.floor(Math.random() * 4)}`;
      link.href = art.href;
      link.title = art.name;
      const img = document.createElement('img');
      img.src = art.imageUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        link.remove();
        artStatus.textContent = 'Some artwork could not be loaded.';
      });
      const label = document.createElement('span');
      label.textContent = art.name;
      link.append(img, label);
      slots[index].append(link);
    }
    artStatus.textContent = artwork.length ? '' : 'No companion artwork is available yet.';
  }

  shuffle.addEventListener('click', showArtwork);

  async function loadCredits() {
    try {
      const response = await fetch('/api/credits', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
      showPeople(data.people);
      artwork = data.artwork;
      showArtwork();
      shuffle.disabled = artwork.length < 2;
      status.textContent = '';
    } catch (error) {
      status.textContent = `Could not load credits. ${error.message}`;
    }
  }
  void loadCredits();
})();
