import test from 'node:test';
import assert from 'node:assert/strict';
import {orderLinkPath} from '../diagnostics.mjs';
import {serviceUrl} from '../links.mjs';

test('a diagnostic opens one ERP order with its exact id on the configured host', () => {
  const path = orderLinkPath('9007199254740993');
  const url = new URL(serviceUrl('erp', path, {erpUrl:'https://erp.example.org'}, 'https://monitor.example.org'));
  assert.equal(url.origin, 'https://erp.example.org');
  assert.equal(url.hash, '#orders?orderId=9007199254740993');
  assert.equal(orderLinkPath('1&orderId=2'), null);
  assert.equal(orderLinkPath(undefined), null);
  assert.equal(orderLinkPath(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(orderLinkPath('9223372036854775808'), null);
});
