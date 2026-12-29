// npm run mock [-- --port 8787]
import { createMockServer } from './app.ts';

const i = process.argv.indexOf('--port');
const port = Number(i > 0 ? process.argv[i + 1] : process.env.MOCK_PORT ?? 8787);
const baseUrl = `http://127.0.0.1:${port}`;
const { app } = createMockServer({ baseUrl });

// Loopback only: the mock never listens on a network interface.
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`TD Warfare mock server on ${baseUrl}  (contract v1, loopback only)`);
  console.log(`Control it:  npm run mock:ctl -- help`);
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
