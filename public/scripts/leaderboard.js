let currentPage = 1;
const PLAYERS_PER_PAGE = 10;
let sortState = {
  key: 'prestige',
  direction: 'desc'
};
const SORT_STORAGE_KEY = 'ledger-sort-preference';
const SORT_KEYS = ['prestige', 'balance', 'netWorth'];
const SORT_DIRECTIONS = ['asc', 'desc'];
const SORT_ORDERS = {
  prestige: ['prestige', 'level', 'experience', 'balance'],
  balance: ['balance', 'prestige', 'level', 'experience'],
  netWorth: ['netWorth', 'prestige', 'level', 'experience']
};

function restoreSortState() {
  try {
    const savedPreference = localStorage.getItem(SORT_STORAGE_KEY);

    if (!savedPreference) {
      return;
    }

    const preference = JSON.parse(savedPreference);
    if (
      !preference ||
      !SORT_KEYS.includes(preference.key) ||
      !SORT_DIRECTIONS.includes(preference.direction)
    ) {
      console.warn('Ignoring invalid saved ledger sorting preference.');
      return;
    }

    sortState = {
      key: preference.key,
      direction: preference.direction
    };
  } catch (error) {
    console.error('Could not restore the saved ledger sorting preference:', error);
  }
}

function saveSortState() {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sortState));
  } catch (error) {
    console.error('Could not save the ledger sorting preference:', error);
  }
}

restoreSortState();

function showError(message) {
  $('#error').textContent = message;
  $('#error').classList.remove('hidden');
}

function renderPlayers() {
  const query = $('#search').value.trim().toLowerCase();

  const sortedPlayers = [...allPlayers].sort(comparePlayers);
  const ranksByPlayerId = new Map(
    sortedPlayers.map((player, index) => [
      String(player.id),
      sortState.direction === 'asc'
        ? sortedPlayers.length - index
        : index + 1
    ])
  );
  const filteredPlayers = sortedPlayers
    .filter(player => {
      const name = String(player.name ?? '').toLowerCase();
      const id = String(player.id ?? '');

      return name.includes(query) || id.includes(query);
    });

  const currentUserIndex = currentUser
    ? filteredPlayers.findIndex(
      player => String(player.id) === String(currentUser.id)
    )
    : -1;
  if (currentUserIndex > 0) {
    filteredPlayers.unshift(filteredPlayers.splice(currentUserIndex, 1)[0]);
  }

  const totalPages = Math.max(
    1,
    Math.ceil(filteredPlayers.length / PLAYERS_PER_PAGE)
  );

  if (currentPage > totalPages) {
    currentPage = totalPages;
  }

  const startIndex = (currentPage - 1) * PLAYERS_PER_PAGE;

  const visiblePlayers = filteredPlayers.slice(
    startIndex,
    startIndex + PLAYERS_PER_PAGE
  );

  $('#playersBody').innerHTML = visiblePlayers
    .map(player => {
      const isCurrentUser = currentUser?.id === player.id;
      return `
      <tr${isCurrentUser ? ' id="current-player-row" class="current-player"' : ''}>
        <td class="rank">#${ranksByPlayerId.get(String(player.id))}</td>
        <td class="name">
          ${esc(player.name || 'Unknown')}
          ${isCurrentUser ? '<span class="you-badge">You</span>' : ''}
        </td>

        <td class="num">
          ${fmt(player.prestige ?? 0)}
        </td>

        <td class="num">
          ${fmt(player.level ?? 0)}
        </td>

        <td class="num">
          ${fmt(player.experience ?? 0)}
        </td>

        <td class="num">
          $${Number(player.balance ?? 0).toLocaleString()}
        </td>

        <td class="num">
          ${player.netWorth == null ? '—' : `$${Number(player.netWorth).toLocaleString()}`}
        </td>

        <td>
          <a
            class="btn"
            href="/profile?id=${encodeURIComponent(player.id)}"
          >
            View profile
          </a>
        </td>
      </tr>
    `;
    })
    .join('');

  $('#empty').classList.toggle(
    'hidden',
    filteredPlayers.length !== 0
  );

  $('#status').textContent =
    `${filteredPlayers.length} adventurer${
      filteredPlayers.length === 1 ? '' : 's'
    } recorded`;

  renderPagination(totalPages, filteredPlayers.length);
  updateSortIndicators();
}

function comparePlayers(a, b) {
  const sortOrder = SORT_ORDERS[sortState.key];

  for (const key of sortOrder) {
    const aValue = Number(a[key] ?? 0);
    const bValue = Number(b[key] ?? 0);
    const difference = sortState.direction === 'asc'
      ? aValue - bValue
      : bValue - aValue;

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

function jumpToCurrentPlayer() {
  if (!currentUser) {
    return;
  }

  $('#search').value = '';
  const playerIndex = allPlayers.findIndex(
    player => String(player.id) === String(currentUser.id)
  );

  if (playerIndex === -1) {
    showError('Your Discord account does not have a player record on the leaderboard yet.');
    return;
  }

  currentPage = 1;
  renderPlayers();
  document
    .querySelector('#current-player-row')
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function updateSortIndicators() {
  document
    .querySelectorAll('th .sort-button')
    .forEach(button => {
      const key = button.dataset.sort;
      const header = button.closest('th');
      const arrow = button.querySelector('.sort-arrow');

      button.classList.remove('active', 'desc');
      header.removeAttribute('aria-sort');

      if (key === sortState.key) {
        button.classList.add('active');

        if (sortState.direction === 'desc') {
          button.classList.add('desc');
          arrow.textContent = '▼';
          header.setAttribute('aria-sort', 'descending');
        } else {
          arrow.textContent = '▲';
          header.setAttribute('aria-sort', 'ascending');
        }
      } else {
        arrow.textContent = '↕';
      }
    });
}

function renderPagination(totalPages, totalPlayers) {
  const pagination = $('#pagination');

  if (totalPages <= 1) {
    pagination.innerHTML = '';
    pagination.classList.add('hidden');
    return;
  }

  pagination.classList.remove('hidden');

  const firstPlayer = (currentPage - 1) * PLAYERS_PER_PAGE + 1;
  const lastPlayer = Math.min(currentPage * PLAYERS_PER_PAGE, totalPlayers);
  const middleStart = Math.max(2, Math.min(currentPage - 1, totalPages - 3));
  const middleEnd = Math.min(totalPages - 1, middleStart + 2);
  const pages = [1];
  for (let page = middleStart; page <= middleEnd; page++) pages.push(page);
  if (totalPages > 1) pages.push(totalPages);
  const pageButtons = pages.map((page, index) => `
    ${index > 0 && page - pages[index - 1] > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : ''}
    <button type="button" class="page-button page-index" data-page="${page}"
      aria-label="Page ${page}" ${page === currentPage ? 'aria-current="page"' : ''}>${page}</button>
  `).join('');

  pagination.innerHTML = `
    <div class="pagination-controls">
      <button type="button" class="page-button page-arrow" id="previousPage"
        aria-label="Previous page" ${currentPage === 1 ? 'disabled' : ''}>‹</button>
      ${pageButtons}
      <button type="button" class="page-button page-arrow" id="nextPage"
        aria-label="Next page" ${currentPage === totalPages ? 'disabled' : ''}>›</button>
    </div>
    <form class="page-jump" id="pageJumpForm">
      <label for="pageJumpInput">Page</label>
      <input id="pageJumpInput" type="number" min="1" max="${totalPages}" step="1"
        value="${currentPage}" required>
      <button type="submit" class="page-go">Go</button>
    </form>
    <span class="pagination-summary">Showing ${firstPlayer}–${lastPlayer} of ${totalPlayers}</span>
  `;

  const goToPage = page => {
    currentPage = page;
    renderPlayers();
    pagination.querySelector('[aria-current="page"]')?.focus();
  };

  pagination.querySelectorAll('[data-page]').forEach(button => {
    button.addEventListener('click', () => goToPage(Number(button.dataset.page)));
  });

  $('#previousPage').addEventListener('click', () => {
    if (currentPage > 1) {
      goToPage(currentPage - 1);
    }
  });

  $('#nextPage').addEventListener('click', () => {
    if (currentPage < totalPages) {
      goToPage(currentPage + 1);
    }
  });

  $('#pageJumpForm').addEventListener('submit', event => {
    event.preventDefault();
    const input = $('#pageJumpInput');
    if (!input.reportValidity()) return;
    goToPage(Number(input.value));
  });
}

$('#search').addEventListener('input', () => {
  currentPage = 1;
  renderPlayers();
});

document
  .querySelectorAll('th .sort-button')
  .forEach(button => {
    button.addEventListener('click', () => {
      const key = button.dataset.sort;

      if (!key) {
        return;
      }

      if (sortState.key === key) {
        sortState.direction =
          sortState.direction === 'desc'
            ? 'asc'
            : 'desc';
      } else {
        sortState.key = key;
        sortState.direction = 'desc';
      }

      saveSortState();
      currentPage = 1;
      renderPlayers();
    });
  });

async function loadPlayers() {
  try {
    await fetchPlayers();
    rankAvailable = true;
    renderPlayers();
  } catch (e) {
    rankAvailable = false;
    showError(`Could not load the ledger. ${e.message}`);
    $('#status').textContent = 'The records could not be summoned.';
  }
}

async function initializePage() {
  const params = new URLSearchParams(location.search);
  requestEarly(`${API_BASE}?view=leaderboard`);
  await initializeAuth();
  const authError = params.get('authError');
  if (authError === 'not-configured') {
    showError('Discord login is not configured on this server yet.');
  } else if (authError === 'discord') {
    showError('Discord login failed. Please try again.');
  }
  await loadPlayers();
  if (params.get('find') === 'me' && rankAvailable) jumpToCurrentPlayer();
}

window.addEventListener('resize', () => {
  renderPlayers();
});

void initializePage();
