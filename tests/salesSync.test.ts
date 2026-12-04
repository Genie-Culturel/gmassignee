import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planSalesWrite } from '../src/lib/salesLogic.ts';
import type { SaleItem } from '../src/lib/sessionRepository.ts';

const item = (id: string, planningMovementId: string | null = null): SaleItem => ({
  id,
  productName: 'Café',
  quantity: 1,
  unitPrice: 3.6,
  paymentMethod: 'twint',
  planningMovementId,
});

test('lignes Pages réinsérées, lignes planning mises à jour sur place', () => {
  const plan = planSalesWrite([item('a'), item('p1', 'm1'), item('sale-1')], ['p1']);
  assert.deepEqual(plan.planningUpdates.map((i) => i.id), ['p1']);
  assert.deepEqual(plan.planningDeletes, []);
  assert.deepEqual(plan.pagesInserts.map((i) => i.id), ['a', 'sale-1']);
});

test('ligne planning retirée par le GM : supprimée', () => {
  const plan = planSalesWrite([item('a')], ['p1', 'p2']);
  assert.deepEqual(plan.planningDeletes.sort(), ['p1', 'p2']);
  assert.deepEqual(plan.planningUpdates, []);
});

test('ligne planning jamais affichée : ni supprimée ni recréée', () => {
  const plan = planSalesWrite([item('a'), item('p9', 'm9')], []);
  assert.deepEqual(plan.planningDeletes, []);
  assert.deepEqual(plan.planningUpdates, []);
  assert.deepEqual(plan.pagesInserts.map((i) => i.id), ['a']);
});
