'use strict';

// Catalog adapter used only by the disposable release fixture.
window.DASHBOARDS = window.DASHBOARDS || [];
window.DASHBOARDS.push({
  id: 'fixture',
  name: 'Fixture',
  mount(container) {
    const marker = document.createElement('p');
    marker.dataset.rehearsalBoard = 'mounted';
    marker.textContent = 'Synthetic rehearsal dashboard';
    container.appendChild(marker);
  },
});
