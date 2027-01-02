'use strict';

// Atrium is a desktop-only bundled dashboard. `hosted` is the host's catalog state
// ({ entries, failed }) or null when none is configured; its hosted-view and
// web-adapter entries follow Design in catalog order.
function dashboardChoices(width, visibleSlot, { hosted = null, hiddenBoards = [] } = {}) {
  return [
    ...(hiddenBoards.includes('design') ? [] : [{ name: 'Design', active: visibleSlot?.startsWith('design:') ?? false }]),
    ...(width >= 600 && !hiddenBoards.includes('atrium') ? [{ name: 'Atrium', atrium: true, active: visibleSlot === 'atrium:' }] : []),
    ...(hosted?.entries || []).filter(entry => !hiddenBoards.includes(entry.id)).map(entry => entry.kind === 'web-adapter'
      ? { name: entry.name, adapterId: entry.id, active: visibleSlot === 'adapter:' + entry.id || (visibleSlot?.startsWith('adapter:' + entry.id + '/') ?? false) }
      : { name: entry.name, hostedId: entry.id, active: visibleSlot === 'hosted:' + entry.id }),
    ...(hosted?.failed ? [{ name: 'Try again', retry: true, active: false }] : []),
  ];
}

module.exports = { dashboardChoices };
