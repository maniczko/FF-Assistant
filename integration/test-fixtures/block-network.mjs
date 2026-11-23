// Test-only process hook: record and block attempted network operations.
import net from 'node:net';
import tls from 'node:tls';
import {writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const block=()=>{writeFileSync(process.env.FF_TEST_NETWORK_MARKER,'blocked'); throw Error('network blocked in offline test');};
net.connect=block;
net.createConnection=block;
net.Socket.prototype.connect=block;
tls.connect=block;
globalThis.fetch=block;
syncBuiltinESMExports();
