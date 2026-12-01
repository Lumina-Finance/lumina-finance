// Where the demo's checks find the built demo and serve it, shared by the server and the checks

import path from 'node:path'

// What npm run build in the demo folder writes in the frontend
export const DEMO_DIST_DIR = path.resolve(import.meta.dirname, '../../frontend/dist-demo')

// A port no other check in this folder listens on
export const DEMO_PORT = 4180
