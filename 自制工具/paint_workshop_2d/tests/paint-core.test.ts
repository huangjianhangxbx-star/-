import test from 'node:test';
import assert from 'node:assert/strict';
import { History, createId, instancePoint, makeGrid, newDocument, pickInstance, validateDocument } from '../src/paint-core.ts';

test('root remains fixed through non-uniform scaling, flip and rotation', () => {
  const source = { id: 'stone', name: '石沿', path: 'stone.png', width: 40, height: 20, root: { x: 5, y: 6 } };
  const instance = { id: 'one', sourceId: source.id, layerId: 'image', x: 34, y: -10, scaleX: -2, scaleY: .5, rotation: 63 };
  assert.deepEqual(instancePoint(instance, source, source.root), { x: 34, y: -10 });
  const input = { x: 33, y: 10 };
  const result = instancePoint(instance, source, instancePoint(instance, source, input), true);
  assert.ok(Math.hypot(result.x - input.x, result.y - input.y) < 1e-6);
});

test('saved deformation keeps normalized source pixel coordinates and a fixed exact root', () => {
  const grid = makeGrid(100, 77, 30, { x: 15, y: 65 });
  assert.equal(grid.points.length, grid.rows * grid.columns);
  assert.deepEqual(grid.points.at(-1), { x: 100, y: 77, u: 100, v: 77 });
  assert.ok(grid.points.some(point => point.fixed && point.u === 15 && point.v === 65));
  assert.ok(grid.points.every(point => point.x === point.u && point.y === point.v));
});

test('transaction snapshots roll back combined edits and saved group state gates hit testing', () => {
  const doc = newDocument('岩洞', 128, 96);
  const layer = doc.layers[0];
  const groupId = createId();
  doc.layers.unshift({ id: groupId, name: '组', kind: 'group', visible: true, locked: true, opacity: 1 });
  layer.groupId = groupId;
  doc.sources.push({ id: 'src', name: '岩石', path: 'src.png', width: 50, height: 50, root: {x: 25, y: 25} });
  doc.instances.push({ id: 'inst', sourceId: 'src', layerId: layer.id, x: 50, y: 50, scaleX: 1, scaleY: 1, rotation: 0 });
  const history = new History(doc);
  assert.equal(pickInstance(doc, { x: 50, y: 50 }), undefined);
  history.begin();
  doc.layers[0].locked = false;
  history.commit();
  assert.equal(pickInstance(doc, { x: 50, y: 50 })?.id, 'inst');
  assert.equal(history.undo().layers[0].locked, true);
  assert.equal(history.redo().layers[0].locked, false);
  assert.equal(validateDocument(JSON.parse(JSON.stringify(history.current))).instances[0].sourceId, 'src');
});
