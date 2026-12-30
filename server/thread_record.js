'use strict';

// Load the value dependency through the same CommonJS entry point first.
// Otherwise Node 22 reparses it as a typeless ES module during desktop startup.
require('../pentacle-chat-core/src/services/chatVideo.ts');
module.exports = require('../pentacle-chat-core/src/services/threadRecord.ts');
