// Telnyx Edge Compute entry point: the platform runs this file as an HTTP server on $PORT (default 8080).
// It simply starts the same Express app that `node src/cli.js serve` runs, so local and edge behave the same.
import { startServer } from './src/server/app.js';

startServer(Number(process.env.PORT || 8080));