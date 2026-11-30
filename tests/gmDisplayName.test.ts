import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareGmTrackingLabel,
  joinPersonName,
  progressionComplete,
  resolveGmDisplayName,
} from '../src/lib/training.ts';

test('joinPersonName : Prénom Nom, ignore les vides', () => {
  assert.equal(joinPersonName('Julien', 'Quinodoz'), 'Julien Quinodoz');
  assert.equal(joinPersonName('Aline', '  '), 'Aline');
  assert.equal(joinPersonName(null, 'Dupont'), 'Dupont');
  assert.equal(joinPersonName('', ''), '');
});

test('resolveGmDisplayName : profil Prénom Nom prioritaire, pas l’e-mail en double', () => {
  assert.equal(
    resolveGmDisplayName({
      first_name: 'Arsenii',
      last_name: 'Nedorezov',
      display_name: 'arsenii.nedorezov@gmail.com',
      email: 'arsenii.nedorezov@gmail.com',
    }),
    'Arsenii Nedorezov'
  );
  assert.equal(
    resolveGmDisplayName({
      display_name: 'alexandre.revaz@gmail.com',
      email: 'alexandre.revaz@gmail.com',
    }),
    null
  );
  assert.equal(
    resolveGmDisplayName({
      display_name: 'Julien Quinodoz',
      email: 'julien@genie-culturel.ch',
    }),
    'Julien Quinodoz'
  );
  assert.equal(
    resolveGmDisplayName({
      name: 'Aino Az',
      display_name: 'ainoaz@outlook.com',
      email: 'ainoaz@outlook.com',
    }),
    'Aino Az'
  );
  assert.equal(
    resolveGmDisplayName({
      display_name: 'gm-unknown',
      email: 'x@y.ch',
      gm_id: 'gm-unknown',
    }),
    null
  );
});

test('compareGmTrackingLabel : ordre alphabétique français sur le nom', () => {
  const rows = [
    { gm_id: '2', display_name: 'Zoé', email: 'z@z.ch' },
    { gm_id: '1', display_name: 'alexandre.revaz@gmail.com', email: 'alexandre.revaz@gmail.com' },
    { gm_id: '3', display_name: 'Aline', email: 'aline@genie-culturel.ch' },
  ];
  const sorted = rows.slice().sort(compareGmTrackingLabel).map((row) => row.gm_id);
  assert.deepEqual(sorted, ['1', '3', '2']);
});

test('progressionComplete : vert seulement si x === total et total > 0', () => {
  assert.equal(progressionComplete(33, 33), true);
  assert.equal(progressionComplete(12, 32), false);
  assert.equal(progressionComplete(0, 37), false);
  assert.equal(progressionComplete(0, 0), false);
});
