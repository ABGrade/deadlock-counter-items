import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('the local lab imports a match, preserves shop cards and compares the same snapshot', {timeout:10_000}, async t => {
  const server = fileURLToPath(new URL('./build/server.mjs', import.meta.url));
  const child = spawn(process.execPath, [server, '--port', '0'], {stdio:['ignore', 'pipe', 'pipe'], windowsHide:true});
  t.after(() => child.kill());
  const [base] = await once(createInterface({input:child.stdout}), 'line');
  const config = await fetch(base + '/lab-config').then(response => response.json());
  assert.ok(config.metadata.heroes.Haze);
  const rows = [
    {event:'match_start', own:'Haze', training:false, client:6895, build:'0.5.2-test'},
    {event:'lineup', own:'Haze', enemies:['Bebop'], phase:'countdown'},
    {event:'calculation', id:1, mode:'live', minute:null, own:'Haze', deathIds:[], scenarioCount:12},
    {event:'scores', calculation:1, scope:'team', offset:0, rows:[['upgrade_colossus',17,17,6400,'saving']]},
    {event:'display', calculation:1, view:'team', budget:6400, slot:'best', cards:[['upgrade_colossus',81]]},
  ].map((event, index) => JSON.stringify({schema:1,session:'fixture',match:1,seq:index+1,second:0,...event})).join('\n');
  const upload = body => fetch(base + '/lab-import', {
    method:'POST', headers:{'Content-Type':'application/octet-stream'}, body,
  });
  const incomplete = await upload(rows.split('\n')[0]);
  assert.equal(incomplete.status, 422);
  const uploaded = await upload(rows);
  assert.equal(uploaded.status, 201);
  const {added} = await uploaded.json();
  const replay = await fetch(base + '/lab-replay?key=' + encodeURIComponent(added[0])).then(response => response.json());
  const [frame] = replay.frames;
  assert.equal(frame.input.minute, 0);
  assert.deepEqual(frame.recorded.displays[0].cards, [['upgrade_colossus',81]]);
  const calculated = await fetch(base + '/lab-evaluate', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input:frame.input,budget:6400,role:'carry'}),
  });
  assert.equal(calculated.status, 200);
  const result = await calculated.json();
  assert.ok(result.current.team.length > 10);
  assert.equal(result.fit.role, 'carry');
  assert.notEqual(result.current.own.role, result.fit.role);
  assert.ok(result.fit.items.some(item => item.key === 'upgrade_colossus'));
});
