'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const cliEngine = require('../services/olt-cli-engine.service');
const { hasPermission } = require('../config/permissions');

test('OLT Vault: enkripsi dan dekripsi kredensial AES-256-GCM bekerja akurat', () => {
  const enc = cliEngine.encryptCredentials({ username: 'noc_admin', password: 'SuperSecret#2026' });
  assert.ok(enc.startsWith('v1:'));
  assert.ok(!enc.includes('SuperSecret#2026'));
  const dec = cliEngine.decryptCredentials(enc);
  assert.equal(dec.username, 'noc_admin');
  assert.equal(dec.password, 'SuperSecret#2026');
});

test('OLT Dynamic CLI Parameter: substitusi verbatim dan blokir injeksi', () => {
  const resolved = cliEngine.resolveCommandTemplate(
    'show ont info {FRAME}/{SLOT} {PORT}',
    [
      { name: 'FRAME', type: 'number', default: '0', required: true },
      { name: 'SLOT', type: 'number', default: '1', required: true },
      { name: 'PORT', type: 'number', required: true },
    ],
    { PORT: '3' }
  );
  assert.equal(resolved, 'show ont info 0/1 3');

  assert.throws(
    () => cliEngine.resolveCommandTemplate('show ont info {PORT}', [{ name: 'PORT', type: 'text', required: true }], { PORT: '1; reload' }),
    /karakter terlarang/i
  );
});

test('OLT CLI Safety & RBAC: deteksi perintah berisiko dan pembatasan role Teknisi vs Superadmin', () => {
  assert.equal(cliEngine.isRiskyCommand('show ont info all'), false);
  assert.equal(cliEngine.isRiskyCommand('reload'), true);
  assert.equal(cliEngine.isRiskyCommand('configure terminal'), true);

  assert.equal(hasPermission({ role: 'superadmin' }, 'olt_cli.manage_commands'), true);
  assert.equal(hasPermission({ role: 'teknisi' }, 'olt_cli.execute'), true);
  assert.equal(hasPermission({ role: 'teknisi' }, 'olt_cli.manage_commands'), false);
  assert.equal(hasPermission({ role: 'teknisi' }, 'olt_cli.config'), false);
});
