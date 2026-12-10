// Lets server modules (which `import "server-only"`) load in the plain-Node worker process.
/* eslint-disable @typescript-eslint/no-require-imports -- plain CommonJS preload for the Node worker */
const Module = require("module");
const path = require("path");
const empty = path.join(__dirname, "..", "node_modules", "server-only", "empty.js");
const orig = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "server-only") return empty;
  return orig.call(this, request, ...rest);
};
