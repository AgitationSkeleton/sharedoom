// pm2 starter for chocolate-relay.mjs: pm2 loads scripts with require(), which some pm2 versions
// cannot do for an ES module, so this CommonJS file imports it instead (arguments pass through).
const path = require('path');
const { pathToFileURL } = require('url');
import(pathToFileURL(path.join(__dirname, 'chocolate-relay.mjs')).href).catch((e) => { console.error(e); process.exit(1); });