const label = document.querySelector('span');
const button = document.querySelector('aside button');
const display = Atrium.mount(document.querySelector('main'), {
  onRoom: (id) => { label.textContent = names[id]; },
});
const names = ['Engine', 'Library', 'Observatory', 'Workshop', 'Garden', 'Studio', 'Archive', 'Maps', 'Forge'];
const lanes = names.map((title, i) => ({ id: String(i), title, state: 'active' }));
const roles = ['worker', 'helper', 'reader', 'lane_lead', 'thread_lead', 'planner'];
const agents = Array.from({ length: 38 }, (_, i) => ({
  id: String(i), lane: i < 14 ? '0' : String(1 + i % 8),
  role: roles[i % roles.length], state: i % 5 ? 'working' : 'idle',
}));
agents.push({ id: 'desk', lane: null, role: 'desk', state: 'working' },
  { id: 'advisor', lane: null, role: 'advisor', state: 'idle' });
agents[4].state = 'waiting';
agents[17].state = 'limited';
const frame = { v: 1, connected: true, lanes, agents };
let theme = 'castle';
display.update(frame, theme);
button.onclick = () => {
  theme = theme === 'castle' ? 'ship' : 'castle';
  button.textContent = theme === 'ship' ? 'Castle' : 'Spaceship';
  display.update(frame, theme);
};
setInterval(() => {
  agents[39].state = agents[39].state === 'idle' ? 'working' : 'idle';
  for (const person of agents.slice(5, 12)) person.lane = person.lane === '0' ? '3' : '0';
  display.update(frame);
}, 8000);
