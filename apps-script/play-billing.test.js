const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');

const properties = {
  ACCESS_TOKEN: 'test-access-token',
  PLAY_BILLING_ENABLED: 'true',
  PLAY_SUBSCRIPTION_PRODUCT_IDS: 'mis_partidos_plus_monthly',
  AI_MONTHLY_SUMMARY_LIMIT: '2',
  PLAY_ENTITLEMENT_CACHE_SECONDS: '300'
};
const cache = new Map();
let month = '2026-12';
let fetchCalls = [];
let playResponse = null;
let summaryCalls = 0;

const context = {
  console,
  Logger: { log() {} },
  ScriptApp: { getOAuthToken() { return 'oauth-test-token'; } },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' },
    computeDigest(algorithm, value) {
      return Array.from(crypto.createHash(algorithm).update(value).digest());
    },
    base64EncodeWebSafe(bytes) {
      return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    },
    formatDate(_date, _zone, pattern) {
      if (pattern === 'yyyy-MM') return month;
      return month + '-10';
    }
  },
  PropertiesService: {
    getScriptProperties() {
      return {
        getProperty(name) { return Object.prototype.hasOwnProperty.call(properties, name) ? properties[name] : null; },
        setProperty(name, value) { properties[name] = String(value); },
        deleteProperty(name) { delete properties[name]; },
        getProperties() { return Object.assign({}, properties); }
      };
    }
  },
  CacheService: {
    getScriptCache() {
      return {
        get(key) { return cache.get(key) || null; },
        put(key, value) { cache.set(key, value); }
      };
    }
  },
  LockService: {
    getScriptLock() {
      return { tryLock() { return true; }, releaseLock() {} };
    }
  },
  UrlFetchApp: {
    fetch(url, options) {
      fetchCalls.push({ url, options });
      return {
        getResponseCode() { return playResponse.status; },
        getContentText() { return JSON.stringify(playResponse.body); }
      };
    }
  },
  ContentService: { MimeType: { JSON: 'json' } }
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(__dirname + '/Codigo_Tavily_transmisiones_UY_v11.gs', 'utf8'), context);
context.json_ = value => value;

function activePurchase(overrides = {}) {
  return Object.assign({
    subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
    acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    lineItems: [{ productId: 'mis_partidos_plus_monthly', expiryTime: '2030-01-01T00:00:00Z' }]
  }, overrides);
}
function request(action, more = {}) {
  return context.doPost({
    postData: { contents: JSON.stringify(Object.assign({
      action, token: 'test-access-token', purchaseToken: 'purchase-token-001'
    }, more)) }
  });
}

// A valid purchase is verified against the fixed package and allowed product.
playResponse = { status: 200, body: activePurchase() };
let result = request('verifyPlayPurchase');
assert.equal(result.ok, true, JSON.stringify(result));
assert.equal(result.data.verified, true);
assert.equal(result.data.productId, 'mis_partidos_plus_monthly');
assert.equal(result.data.remaining, 2);
assert.ok(fetchCalls[0].url.includes('/applications/uy.federico.mispartidos/'));
assert.ok(fetchCalls[0].url.endsWith('/tokens/purchase-token-001'));
assert.equal(fetchCalls[0].options.headers.Authorization, 'Bearer oauth-test-token');

// A recent verification is cached without retaining the raw purchase token.
result = request('verifyPlayPurchase');
assert.equal(result.ok, true);
assert.equal(fetchCalls.length, 1);
assert.equal(Object.keys(properties).some(key => properties[key] === 'purchase-token-001'), false);

// A valid Google response is insufficient if the product does not match.
playResponse = { status: 200, body: activePurchase({
  lineItems: [{ productId: 'other_product', expiryTime: '2030-01-01T00:00:00Z' }]
}) };
result = request('verifyPlayPurchase', { purchaseToken: 'wrong-product-token' });
assert.equal(result.ok, false);
assert.equal(result.errorCode, 'PLAY_SUBSCRIPTION_INACTIVE');

// Expired and pending subscriptions must not receive AI access.
playResponse = { status: 200, body: activePurchase({
  lineItems: [{ productId: 'mis_partidos_plus_monthly', expiryTime: '2020-01-01T00:00:00Z' }]
}) };
result = request('verifyPlayPurchase', { purchaseToken: 'expired-token' });
assert.equal(result.errorCode, 'PLAY_SUBSCRIPTION_INACTIVE');
playResponse = { status: 200, body: activePurchase({ subscriptionState: 'SUBSCRIPTION_STATE_PENDING' }) };
result = request('verifyPlayPurchase', { purchaseToken: 'pending-token' });
assert.equal(result.errorCode, 'PLAY_SUBSCRIPTION_INACTIVE');
playResponse = { status: 200, body: activePurchase({ subscriptionState: 'SUBSCRIPTION_STATE_CANCELED' }) };
result = request('verifyPlayPurchase', { purchaseToken: 'canceled-but-unexpired-token' });
assert.equal(result.ok, true, 'una cancelación mantiene el acceso hasta el vencimiento');
playResponse = { status: 503, body: { error:'simulated unavailable' } };
result = request('verifyPlayPurchase', { purchaseToken: 'google-api-outage-token' });
assert.equal(result.ok, false);
assert.equal(result.errorCode, 'PLAY_VERIFY_UNAVAILABLE');

// AI calls require verified purchase and atomically consume the monthly quota.
playResponse = { status: 200, body: activePurchase() };
context.obtenerResumenPartido = () => { summaryCalls++; return { ok: true, fixtureId: 'fixture-1' }; };
const summary = {
  fixtureId: 'fixture-1', local: 'Peñarol', visitante: 'Nacional', fecha: '10/12/2026'
};
result = request('matchSummary', summary);
assert.equal(result.ok, true, JSON.stringify(result));
assert.equal(result.usage.used, 1);
assert.equal(summaryCalls, 1);
result = request('matchSummary', summary);
assert.equal(result.ok, true);
assert.equal(result.usage.used, 2);
assert.equal(summaryCalls, 2);
result = request('matchSummary', summary);
assert.equal(result.ok, false);
assert.equal(result.errorCode, 'AI_MONTHLY_LIMIT');
assert.equal(summaryCalls, 2, 'no debe invocar IA después de agotar el cupo');

// A server-cached summary remains available to a verified subscriber without consuming quota.
cache.set('matchSummary_tavily_lite_v13_fixture-cached-no-quota', JSON.stringify({ ok:true, fixtureId:'fixture-cached-no-quota' }));
result = request('matchSummary', Object.assign({}, summary, {
  fixtureId:'fixture-cached-no-quota', purchaseToken:'purchase-token-cache'
}));
assert.equal(result.ok, true);
assert.equal(result.usage.used, 0);

// The old GET route is blocked when billing is enabled.
result = context.doGet({ parameter: {
  action: 'matchSummary', token: 'test-access-token', fixtureId: 'fixture-get',
  local: 'Peñarol', visitante: 'Nacional', fecha: '10/12/2026'
} });
assert.equal(result.ok, false);
assert.equal(result.errorCode, 'PLAY_BILLING_POST_REQUIRED');

// Access control, malformed bodies and disabled billing fail closed.
result = request('verifyPlayPurchase', { token: 'wrong-token' });
assert.equal(result.ok, false);
assert.match(result.error, /no autorizado/i);
result = context.doPost({ postData: { contents: '{broken' } });
assert.equal(result.errorCode, 'INVALID_POST_BODY');
properties.PLAY_BILLING_ENABLED = 'false';
result = request('matchSummary', summary);
assert.equal(result.errorCode, 'PLAY_BILLING_DISABLED');
properties.PLAY_BILLING_ENABLED = 'true';

// Monthly accounting rolls over in Uruguay and removes old month counters.
month = '2027-01';
playResponse = { status: 200, body: activePurchase() };
result = request('matchSummary', summary);
assert.equal(result.ok, true);
assert.equal(result.usage.month, '2027-01');
assert.equal(result.usage.used, 1);
assert.equal(Object.keys(properties).some(key => key.startsWith('AI_USAGE_2026_12_')), false);

console.log('OK: pruebas simuladas de Google Play Billing, validación de suscripción, POST, control mensual y límites de IA');
