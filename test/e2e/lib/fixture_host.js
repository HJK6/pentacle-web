'use strict';

// Restart with a fresh chat client singleton. The public CLI only accepts a
// private deployment config. This fixture uses the host's programmatic API.
require('../../../server').main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
