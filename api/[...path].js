// Vercel serverless entry for every /api/<anything> URL.
// Express receives the original path, so routes in src/routes work unchanged.
const app = require("../src/app");

module.exports = app;
