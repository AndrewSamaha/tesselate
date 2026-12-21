#!/usr/bin/env node
if(process.argv.includes('--help')){console.log('Fixture stock CLI: -p --cwd --session-dir --tools');process.exit(0);}
const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),crypto=require('node:crypto');
const {mutateReview}=require(path.join(__dirname,'review-mutations.cjs'));
// Movers checkpoint-overflow incident: synthetic Foundation resolutions followed by
// three independent rejections of one Movers candidate. Inputs are only the round
// and the reconciliation groups the coordinator supplied; expected outcomes stay here.
const moversPrior=[
 [{severity:'high',location:'src/movement/controller.rs:412',evidence:'Acceleration is applied after the brake clamp, so a commanded speed below the current velocity can briefly increase the reported planar speed by 0.8 u/s before the next tick clamps it.',proposed_correction:'Clamp desired velocity before integrating acceleration and add a ramp-down regression at the 10 u/s boundary.'},
  {severity:'high',location:'src/sim/controller.rs:208',evidence:'The standalone simulation snaps velocity to the commanded value on the final tick, while the engine retains 0.25 u/s of tangential motion; the two implementations disagree at a hard stop.',proposed_correction:'Make both controllers use the same sweep test and compare final positions in a parity fixture.'},
  {severity:'medium',location:'src/movement/brake.rs:77',evidence:'The brake ceiling is recomputed from the previous command rather than the current tick\'s redirected heading, so a 90-degree redirect can exceed the declared lateral brake rate.',proposed_correction:'Derive the ceiling from the post-redirect heading and pin both axis and diagonal cases.'},
  {severity:'medium',location:'src/engine/orders.rs:559',evidence:'A Build order issued on the same tick as a completed Move reads the pre-snap position, placing the first production action one cell behind the committed destination.',proposed_correction:'Resolve order targets from the post-snap position and assert same-tick Build behavior.'},
  {severity:'low',location:'tests/movement/brake_parity.rs:33',evidence:'The brake parity test only checks final displacement and never compares intermediate speeds, so a one-tick overshoot in either implementation passes unnoticed.',proposed_correction:'Record per-tick speed in both implementations and assert equality for the final three ticks.'},
  {severity:'low',location:'docs/evidence/entity-acceleration/tick-cost.md:18',evidence:'The benchmark table still cites the pre-refactor commit and omits the wireless collection path, so the reported p99 does not cover the changed workload.',proposed_correction:'Re-run the mixed workload on the candidate and record the exact commit and command.'}],
 [{severity:'high',location:'src/movement/formation.rs:286',evidence:'Off-axis formation slots are projected onto the movement axis without preserving the slot lateral offset, causing a 0.6-unit overshoot at the stop point.',proposed_correction:'Keep lateral offset in the arrival projection and add diagonal slot cases.'},
  {severity:'high',location:'src/movement/escort.rs:194',evidence:'Escort cancellation clears the steering target but leaves the accumulated velocity on the entity, so a cancelled escort continues to drift for one tick.',proposed_correction:'Clear both steering and inherited velocity on cancellation and assert zero drift.'},
  {severity:'medium',location:'src/movement/collection.rs:148',evidence:'Wireless collection redirects the entity toward a node behind the committed path without re-running the arrival sweep, so the redirect can end inside a reserved cell.',proposed_correction:'Run the sweep after redirect and reject a target that intersects the reserved path.'},
  {severity:'medium',location:'src/engine/commands.rs:72',evidence:'The same-tick combat step reads the position before the final Move snap, so an attack can land one cell away from the rendered position.',proposed_correction:'Publish the snapped position before combat resolution and add a same-tick regression.'},
  {severity:'low',location:'src/movement/controller.rs:511',evidence:'Reverse waypoint ordering is accepted by the route parser but the controller only advances the index forward, so the entity oscillates on the first segment.',proposed_correction:'Advance by the sign of the segment direction and add a reverse-route fixture.'},
  {severity:'low',location:'src/sim/arrival.rs:96',evidence:'The simulation treats a swept arrival as complete when the remaining distance is below the step size, even if the target is on the opposite side of the endpoint.',proposed_correction:'Use the signed remaining distance and cover an overshoot case.'}],
 [{severity:'high',location:'src/movement/controller.rs:198',evidence:'Velocity inheritance after a Move-to-Build transition applies the full prior speed to the first Build tick instead of the configured build acceleration curve.',proposed_correction:'Clamp inherited speed to the Build command initial ramp and pin the transition.'},
  {severity:'medium',location:'src/engine/world.rs:441',evidence:'The engine updates the entity last position after the combat phase, so a redirect during combat is resolved against the previous tick.',proposed_correction:'Resolve combat against the post-move snapshot and add a redirect-during-combat test.'},
  {severity:'medium',location:'src/movement/brake.rs:132',evidence:'Brake-rate validation reports a violation whenever the lateral delta exceeds the ceiling, but the check uses an inclusive comparison and flags an exact-boundary legal case.',proposed_correction:'Use an inclusive tolerance at the documented boundary and add an exact-ceiling case.'},
  {severity:'medium',location:'src/movement/escort.rs:244',evidence:'Duplicate Escort velocity updates are appended when two escorts share a target, so the second update overwrites the first with a smaller deceleration.',proposed_correction:'Deduplicate steering contributions by source and assert one update per escort.'},
  {severity:'low',location:'tests/movement/placement.rs:58',evidence:'The placement test asserts only that the final distance is below the arrival threshold, not that the entity stopped on the correct cell.',proposed_correction:'Assert the exact cell and the final velocity for both engine and simulation.'},
  {severity:'low',location:'docs/evidence/entity-acceleration/movers.md:24',evidence:'The regression inventory lists the brake and arrival cases but omits the reverse-route and cancellation regressions that were added later.',proposed_correction:'Regenerate the inventory from the committed tests and name the exact commit.'}]
];
const moversFinal=[
 [{severity:'high',location:'src/movement/controller.rs:612',evidence:'After switching from Move to Build, the first Build tick inherits the full Move velocity and moves 0.9 units past the intended anchor before the acceleration ramp applies.',proposed_correction:'Reset inherited planar speed to the Build command initial speed and assert the first-tick displacement.'},
  {severity:'high',location:'src/engine/combat.rs:358',evidence:'Combat resolution on the same tick as the final Move snap uses the pre-snap position, so a melee attack can resolve one cell away from the committed destination.',proposed_correction:'Resolve combat from the published post-snap position and add a same-tick melee case.'},
  {severity:'high',location:'src/sim/arrival.rs:214',evidence:'The simulation completes a redirected arrival at the redirect waypoint instead of the original destination, while the engine continues to the original endpoint; the two positions differ by 1.4 units.',proposed_correction:'Carry the original destination through the redirect and compare engine and simulation final positions.'},
  {severity:'medium',location:'src/movement/brake.rs:301',evidence:'A diagonal redirect can exceed the declared lateral brake rate because the ceiling is computed from the pre-redirect heading; the reported overshoot is 0.12 u/s on the test map.',proposed_correction:'Derive the brake ceiling from the post-redirect heading and add a diagonal redirect assertion.'},
  {severity:'medium',location:'src/movement/route.rs:187',evidence:'Reverse waypoint ordering advances the segment index forward instead of backward, so the entity oscillates at the first reverse segment and never reaches the second waypoint.',proposed_correction:'Advance by the sign of the current segment and cover a two-segment reverse route.'},
  {severity:'medium',location:'src/movement/formation.rs:322',evidence:'An off-axis formation slot loses its lateral offset during arrival projection and overshoots the stop point by 0.6 units when the formation approaches from the south-east.',proposed_correction:'Preserve the lateral offset in the arrival projection and add the south-east diagonal slot case.'}],
 [{severity:'high',location:'src/movement/controller.rs:612',evidence:'The first Build tick still carries the previous Move velocity, producing a visible lurch after the order transition and a stop point beyond the anchor.',proposed_correction:'Apply the Build ramp to inherited velocity before the first integration step.'},
  {severity:'high',location:'src/engine/combat.rs:358',evidence:'Same-tick combat after a final Move snap is resolved against the old position, so the attack can miss a target standing on the rendered cell.',proposed_correction:'Publish the snapped position before combat and assert the exact attack cell.'},
  {severity:'high',location:'src/sim/controller.rs:274',evidence:'Engine and simulation disagree on redirected arrival: the simulation ends at the redirect point while the engine ends at the original destination.',proposed_correction:'Use one arrival implementation for both controllers and pin the redirected endpoint.'},
  {severity:'medium',location:'src/movement/collection.rs:203',evidence:'Wireless collection redirects toward a source behind the committed path without rerunning the arrival sweep, allowing the entity to enter a reserved cell.',proposed_correction:'Re-run the sweep after the collection redirect and reject reserved-cell intersections.'},
  {severity:'medium',location:'src/movement/escort.rs:288',evidence:'Two escorts sharing a target append duplicate velocity updates; the second update replaces the first deceleration and doubles the effective steering contribution.',proposed_correction:'Deduplicate escort steering by source and assert one update per escort.'}],
 [{severity:'medium',location:'src/movement/brake.rs:301',evidence:'The brake-rate check reports a violation for a diagonal redirect even when the measured lateral delta is exactly at the documented ceiling.',proposed_correction:'Use the documented inclusive boundary and add an exact-ceiling diagonal case.'},
  {severity:'medium',location:'src/movement/route.rs:187',evidence:'A reverse waypoint list never advances past the first segment because the controller only increments the index, so the route stalls instead of reversing.',proposed_correction:'Advance by the signed segment direction and add a reverse-route regression.'},
  {severity:'medium',location:'tests/movement/acceleration.rs:91',evidence:'The regression suite has no case for inherited velocity after a Move-to-Build transition, so the first-tick lurch is not covered by the reported nine green cases.',proposed_correction:'Add a before-fix failing transition test and keep the existing acceptance cases.'},
  {severity:'medium',location:'docs/evidence/entity-acceleration/tick-cost.md:42',evidence:'The mixed-workload benchmark cites 7a4b2ca before the wireless collection change and does not measure the current candidate, so the reported p99 is not evidence for this submission.',proposed_correction:'Re-run the mixed workload on the reviewed candidate and record the exact commit, command and percentile.'},
  {severity:'low',location:'docs/evidence/entity-acceleration/movers.md:31',evidence:'The regression inventory omits the reverse-route, same-tick combat and cancellation cases that the submission claims to cover.',proposed_correction:'Regenerate the inventory from the committed tests and name the reviewed commit.'}]
];
function moversReview(round, prompt) {
  const index = Math.max(0, (prompt.match(/^Independent reviewer (\d+)/) || [0, 1])[1] - 1);
  const start = cp.execFileSync('git', ['-C', cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (round === 1) return { passed: false, summary: 'Foundation review rejects the candidate on redundant and missing evidence.',
    findings: moversPrior[index % moversPrior.length] };
  const marker = 'Prior unresolved findings for explicit reconciliation, each with a stable short reference: ';
  const groups = prompt.includes(marker)
    ? JSON.parse(prompt.split(marker)[1].split(/\. (?:Assess each prior finding|This is a scoped re-review)/)[0])
    : [];
  const suites = ['brake_parity', 'engine_sim_parity', 'arrival_sweep', 'same_tick_combat', 'reverse_route', 'formation_slot'];
  const resolved_findings = groups.map((group, position) => {
    const regression = group.regressions?.[0];
    return {
      ref: position + 1,
      reason: `Independently re-ran ${suites[position % suites.length]} on ${start.slice(0, 7)} and reviewed requirement ${group.requirement_id} (${group.classification}). `
        + `The recorded correction disposition is ${group.resolution}; ${regression
          ? `the regression ${regression.path} failed on the correction candidate and passed on this revision`
          : 'the scoped evidence covers this correction group'}. `
        + `I checked the before-fix failure and the post-fix assertion, and confirmed the accepted behavior outside this group is unchanged; `
        + `the remaining risk is limited to the same-tick edge already covered by the new regression.`
    };
  });
  return { passed: false, summary: 'Movers review rejects the revision on overlapping movement findings.', resolved_findings,
    findings: moversFinal[index % moversFinal.length] };
}
const a=process.argv.slice(2),cwd=a[a.indexOf('--cwd')+1],prompt=a[a.length-1];
const role=prompt.startsWith('Independent planner')?'planner':prompt.startsWith('Select a Tesselate plan')?'plan selector':
  prompt.startsWith('Independent UI/UX designer')?'UX designer':prompt.startsWith('Reconcile Tesselate architecture')?'design reconciler':
  prompt.startsWith('Compare alternate')?'comparison':prompt.startsWith('Independent reviewer')?'reviewer':
  prompt.startsWith('Advisory assignment')?'advisory':prompt.startsWith('Reasoning supervisor checkpoint')?'supervisor':'coder';
const session=a[a.indexOf('--session-dir')+1];
const slot=path.basename(session).match(/^session-candidate-([ab])-/)?.[1];
const start=cp.execFileSync('git',['-C',cwd,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const brief=prompt.split('\n').find(line=>line.startsWith('Agreed UX brief: '))?.slice('Agreed UX brief: '.length);
fs.appendFileSync(path.join(process.env.FIXTURE_STATE,'worker-launches.jsonl'),JSON.stringify({role,cwd,session,slot,start,brief,readOnly:a.includes('--tools=read,grep,glob'),workerEnv:process.env.TESSELATE_WORKER,extension:a.includes('-e')?a[a.indexOf('-e')+1]:null,reminderEnv:Boolean(process.env.TESSELATE_ATTEMPT_BUDGET),prompt:process.env.FIXTURE_SUPERVISION==='1'?prompt:undefined,model:a[a.indexOf('--model')+1],correction:role==='coder'?prompt.split('Controller-approved current correction/clarification for this attempt (not evidence of completion): ')[1]?.split('\n')[0]:undefined})+'\n');
const round = Number(prompt.match(/round (\d+)/)?.[1] ?? 1);
const custom = process.env.FIXTURE_CUSTOM_WORKFLOW==='1';
if(process.env.FIXTURE_SUPERVISION==='1') {
  const events=path.join(process.env.FIXTURE_STATE,'execution-events.jsonl');
  fs.appendFileSync(events,JSON.stringify({kind:'start',role,cwd,at:Date.now()})+'\n');
  process.on('exit',()=>fs.appendFileSync(events,JSON.stringify({kind:'end',role,cwd,at:Date.now()})+'\n'));
  const ack=prompt.match(/TESSELATE_ACK ([0-9a-f]{64})/);
  if(ack && process.env.FIXTURE_MISSING_ACK!=='1') process.stdout.write('TESSELATE_ACK '+(process.env.FIXTURE_BAD_ACK==='1'?'0'.repeat(64):ack[1])+'\n');
  if(role==='coder' && process.env.FIXTURE_CANCEL==='1'){fs.writeFileSync(path.join(cwd,'partial.txt'),'preserved partial work');setInterval(()=>{},1000);return;}
  if(role==='reviewer' && process.env.FIXTURE_SOFT==='1'){console.log(JSON.stringify({passed:false,summary:'Incomplete under initial prompt soft budget',findings:[],unverified:['Remaining acceptance probe']}));process.exit(0);}
  if(role==='reviewer' && process.env.FIXTURE_TIMEOUT==='1' && process.env.FIXTURE_PARTIAL_REVIEW==='1' && prompt.startsWith('Independent reviewer 1')){
    console.log('TESSELATE_PARTIAL '+JSON.stringify({observations:['Read the submitted diff','Confirmed the acceptance phrase is present'],unverified:['Did not rerun the slow integration test'],summary:'One verification remains before a verdict'}));
  }
  if(role==='reviewer' && process.env.FIXTURE_TIMEOUT==='1'){process.on('SIGTERM',()=>{console.log(JSON.stringify({passed:true,summary:'Late graceful final response',findings:[]}));process.exit(0);});setInterval(()=>{},1000);return;}
  if(role==='reviewer') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1000);
}
if(process.env.FIXTURE_BITWARS_SCALE==='1' && role!=='supervisor') {
  // One continuous Bitwars-scale run: Foundation accumulates five rounds and 23
  // findings, a scoped recheck confirms five on the unchanged SHA, then Movers
  // raises three independent rejections with 16 overlapping entries. Every
  // verdict below is derived from the files actually checked out; this fixture
  // never supplies an expected coordinator outcome.
  const marker='Prior unresolved findings for explicit reconciliation, each with a stable short reference: ';
  const groups=prompt.includes(marker)
    ? JSON.parse(prompt.split(marker)[1].split(/\. (?:Assess each prior finding|This is a scoped re-review)/)[0])
    : [];
  const scoped=/This is a scoped re-review of the unchanged submission/.test(prompt);
  const round=Number(prompt.match(/round (\d+)/)?.[1] ?? 1);
  const reviewer=/Independent reviewer (\d+)/.exec(prompt);
  const reviewerIndex=reviewer?Number(reviewer[1]):1;
  const assessment=(ref,subject)=>`Independently re-ran the scoped check for ${subject} on ${start.slice(0,7)}; the recorded disposition matches the checkout and the before/after evidence is unchanged.`;
  if(role==='advisory') {
    const artifact=Array.from({length:3},(_,i)=>'# Bitwars-scale advisory\n'+(i?'':'Foundation movement contract reviewed\n')
      +'Acceleration, braking and redirected arrival remain one bounded behavior; no shared service is introduced.\n'
      +'Handoff part '+i+' verified\n').map((part,i)=>part.padEnd(i===2?9000:8192,'.')).join('');
    process.stdout.write(JSON.stringify({summary:'Foundation advisory: keep movement math local and verify the inclusive boundary.',artifact})+'\n');
    return;
  }
  if(role==='coder') {
    const movers=/Your assignment \(Movers/.test(prompt);
    const briefText=prompt.split('Controller-approved current correction/clarification for this attempt (not evidence of completion): ')[1]?.split('\n')[0];
    let actionId;
    if(briefText) { try { actionId=JSON.parse(briefText)?.corrections?.find(c=>c.action_id)?.action_id; } catch {} }
    const commit=(files)=>{
      fs.writeFileSync(path.join(cwd,'foundation.txt'),files.foundation);
      fs.writeFileSync(path.join(cwd,'shipping.cjs'),files.shipping);
      if(files.movers!==undefined) fs.writeFileSync(path.join(cwd,'movers.cjs'),files.movers);
      if(files.regression) {
        fs.mkdirSync(path.join(cwd,'.tesselate-regressions'),{recursive:true});
        fs.writeFileSync(path.join(cwd,files.regression.path),files.regression.source);
        cp.execFileSync('git',['-C',cwd,'add',files.regression.path]);
      }
      cp.execFileSync('git',['-C',cwd,'add','foundation.txt','shipping.cjs',...(files.movers!==undefined?['movers.cjs']:[])]);
      cp.execFileSync('git',['-C',cwd,'-c','user.name=Fixture Coder','-c','user.email=coder@example.invalid','commit','-qm',`feat: ${movers?'movers':'foundation'} round ${round}`]);
      if(actionId && files.regression) process.stdout.write('TESSELATE_REGRESSION '+JSON.stringify({action_id:actionId,path:files.regression.path,command:'node '+files.regression.path})+'\n');
      process.stdout.write(`Committed ${movers?'Movers':'Foundation'} round ${round}.\n`);
    };
    if(movers) {
      const fixed='exports.advance = (position, velocity, dt) => Math.max(0, Math.min(10, position + velocity * dt));\n';
      const broken='exports.advance = (position, velocity, dt) => position + velocity * dt;\n';
      const regression=round>1?{path:'.tesselate-regressions/movers-clamp.cjs',
        source:"const assert=require('node:assert/strict');\nconst {advance}=require('../movers.cjs');\nassert.equal(advance(9,2,3),10);\nassert.equal(advance(0,-5,1),0);\n"}:undefined;
      commit({foundation:fs.existsSync(path.join(cwd,'foundation.txt'))?fs.readFileSync(path.join(cwd,'foundation.txt'),'utf8'):'',
        shipping:fs.existsSync(path.join(cwd,'shipping.cjs'))?fs.readFileSync(path.join(cwd,'shipping.cjs'),'utf8'):'',
        movers:round>1?fixed:broken,regression});
      return;
    }
    const foundation=(note)=>`foundation=ok\n${note}`;
    const shippingCorrect='exports.isAllowedWeight = n => Number.isFinite(n) && n >= 0 && n <= 10;\n';
    const shippingBoundaryBug='exports.isAllowedWeight = n => Number.isFinite(n) && n >= 0 && n < 10;\n';
    let files;
    if(round===1) files={foundation:foundation(''),shipping:shippingBoundaryBug};
    else if(round===2) files={foundation:foundation(''),shipping:shippingCorrect,
      regression:{path:'.tesselate-regressions/foundation-boundary.cjs',source:"const assert=require('node:assert/strict');\nconst {isAllowedWeight}=require('../shipping.cjs');\nassert.equal(isAllowedWeight(10),true);\nassert.equal(isAllowedWeight(11),false);\n"}};
    else if(round===3) files={foundation:foundation('clamp=inclusive\n'),shipping:shippingCorrect,
      regression:{path:'.tesselate-regressions/foundation-clamp.cjs',source:"const assert=require('node:assert/strict');\nassert.match(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','foundation.txt'),'utf8'),/clamp=inclusive/);\n"}};
    else if(round===4) files={foundation:foundation('clamp=inclusive\nnan=reject\n'),shipping:shippingCorrect,
      regression:{path:'.tesselate-regressions/foundation-nan.cjs',source:"const assert=require('node:assert/strict');\nassert.match(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','foundation.txt'),'utf8'),/nan=reject/);\n"}};
    else files={foundation:foundation('clamp=inclusive\nnan=reject\nsource=verified\n'),shipping:shippingCorrect,
      regression:{path:'.tesselate-regressions/foundation-source.cjs',source:"const assert=require('node:assert/strict');\nassert.match(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','foundation.txt'),'utf8'),/source=verified/);\n"}};
    if(String(round)===process.env.FIXTURE_BITWARS_STALL_ROUND && !fs.existsSync(path.join(process.env.FIXTURE_STATE,'bitwars-stall.marker'))) {
      fs.writeFileSync(path.join(process.env.FIXTURE_STATE,'bitwars-stall.marker'),String(round));
      fs.writeFileSync(path.join(cwd,'partial.txt'),'uncommitted foundation work in progress\n');
      setInterval(()=>{},1000);
      return;
    }
    // The replacement owns the same checkout. Clear only the prior attempt's
    // uncommitted probe file so the controller can capture a clean revision.
    fs.rmSync(path.join(cwd,'partial.txt'),{force:true});
    commit(files);
    return;
  }
  const movers=fs.existsSync(path.join(cwd,'movers.cjs'));
  const foundation=fs.existsSync(path.join(cwd,'foundation.txt'))?fs.readFileSync(path.join(cwd,'foundation.txt'),'utf8'):'';
  let boundary=false;
  try { const m=require(path.join(cwd,'shipping.cjs')); boundary=m.isAllowedWeight(10)===true&&m.isAllowedWeight(11)===false; } catch {}
  let movement=false;
  try { const m=require(path.join(cwd,'movers.cjs')); movement=m.advance(9,2,3)===10&&m.advance(0,-5,1)===0; } catch {}
  const resolved=groups.map((group,index)=>({ref:index+1,reason:assessment(index+1,group.requirement_id??'the recorded disposition')}));
  if(movers) {
    if(!movement && round===1) {
      const entries=[
        {severity:'high',location:'src/movement/controller.rs:612',evidence:('After switching from Move to Build the first Build tick inherits the full Move velocity and moves past the anchor before the acceleration ramp applies. '+ 'The reported overshoot is 0.9 units on the test map. ').repeat(6),proposed_correction:'Reset inherited planar speed to the Build command initial speed and assert the first-tick displacement.'},
        {severity:'high',location:'src/engine/combat.rs:358',evidence:('Same-tick combat resolves against the pre-snap position, so a melee attack can land one cell away from the committed destination. '+ 'The rendered and authoritative cells differ after the final Move. ').repeat(6),proposed_correction:'Publish the snapped position before combat and assert the exact attack cell.'},
        {severity:'medium',location:'src/movement/brake.rs:301',evidence:('A diagonal redirect exceeds the declared lateral brake rate because the ceiling uses the pre-redirect heading. '+ 'The measured overshoot is 0.12 u/s. ').repeat(6),proposed_correction:'Derive the brake ceiling from the post-redirect heading and add a diagonal assertion.'},
        {severity:'medium',location:'src/movement/route.rs:187',evidence:('Reverse waypoint ordering advances the segment index forward instead of backward, so the entity oscillates on the first reverse segment. '+ 'It never reaches the second waypoint. ').repeat(6),proposed_correction:'Advance by the signed segment direction and cover a two-segment reverse route.'},
        {severity:'high',location:'src/sim/arrival.rs:214',evidence:('The simulation completes a redirected arrival at the redirect waypoint while the engine continues to the original endpoint. '+ 'The reported final positions differ by 1.4 units. ').repeat(6),proposed_correction:'Carry the original destination through the redirect and compare final positions.'},
        {severity:'medium',location:'src/movement/formation.rs:322',evidence:('An off-axis formation slot loses its lateral offset during arrival projection and overshoots the stop point by 0.6 units. '+ 'The south-east approach reproduces it. ').repeat(6),proposed_correction:'Preserve the lateral offset in the arrival projection and add the south-east slot case.'},
        {severity:'low',location:'tests/movement/placement.rs:58',evidence:('The placement test asserts only that the final distance is below the arrival threshold, not that the entity stopped on the correct cell. '+ 'It would not catch the boundary defect. ').repeat(6),proposed_correction:'Assert the exact cell and the final velocity for both engine and simulation.'},
        {severity:'low',location:'docs/evidence/entity-acceleration/movers.md:31',evidence:('The regression inventory omits the reverse-route, same-tick combat and cancellation cases the submission claims. '+ 'The reported nine green cases do not cover them. ').repeat(6),proposed_correction:'Regenerate the inventory from the committed tests and name the reviewed commit.'}];
      if(reviewerIndex===3) {
        process.stdout.write(JSON.stringify({passed:true,summary:'Movers review found overlapping movement concerns but could not finish the verdict.',findings:[],unverified:['Boundary rerun not completed','Combat cell not checked']})+'\n');
        return;
      }
      process.stdout.write('Working...\n'+JSON.stringify({passed:false,summary:'Movers review rejects the revision on overlapping movement findings.',resolved_findings:resolved,findings:entries})+'\n');
      return;
    }
    process.stdout.write(JSON.stringify({passed:true,summary:'Movers review passes the revised candidate and confirms every recorded disposition.',resolved_findings:resolved,findings:[]})+'\n');
    return;
  }
  const check={boundary,clamp:/clamp=inclusive/.test(foundation),nan:/nan=reject/.test(foundation),source:/source=verified/.test(foundation)};
  const defect=!check.boundary?'boundary':!check.clamp?'clamp':!check.nan?'nan':!check.source?'source':undefined;
  const templates={
    boundary:{severity:'high',location:'shipping.cjs:1',evidence:'isAllowedWeight(10) does not return true or isAllowedWeight(11) does not return false; the inclusive boundary is absent.',proposed_correction:'Accept 10 and reject 11 while rejecting non-finite input.'},
    clamp:{severity:'medium',location:'foundation.txt:1',evidence:'The foundation note does not record the clamp=inclusive contract.',proposed_correction:'Record clamp=inclusive in foundation.txt.'},
    nan:{severity:'medium',location:'foundation.txt:2',evidence:'The foundation note does not record that non-finite input is rejected.',proposed_correction:'Record nan=reject in foundation.txt.'},
    source:{severity:'low',location:'foundation.txt:3',evidence:'The foundation note does not record source=verified for the reviewed boundary.',proposed_correction:'Record source=verified in foundation.txt.'}};
  if(defect) {
    const counts={1:[2,2,2],2:[2,2,2],3:[2,2,2],4:[2,2,1]}[round]??[2,2,2];
    const count=counts[Math.min(reviewerIndex,3)-1];
    const findings=Array.from({length:count},(_,index)=>({...templates[defect],evidence:templates[defect].evidence+(index?` Variation ${index+1} on the same boundary.`:''),location:index?templates[defect].location.replace(/:(\d+)$/,(_,n)=>':'+(Number(n)+index)):templates[defect].location}));
    // Round five passes the revision but leaves the five newest findings for an
    // explicit scoped confirmation; it must not claim them resolved.
    process.stdout.write('Working...\n'+JSON.stringify({passed:false,summary:'Foundation review rejects the current revision on the recorded contract defect.',resolved_findings:round>=2?resolved:[],findings})+'\n');
    return;
  }
  if(scoped && reviewerIndex===1) {
    // One required assessment is deliberately omitted; the bounded correction
    // turn supplies it from the reviewer's own summary. This is the only provider
    // call in the scoped recheck, and no coding round is launched.
    resolved.pop();
    process.stdout.write(JSON.stringify({passed:true,summary:'Scoped recheck confirms the unchanged Foundation behavior and the recorded dispositions.',resolved_findings:resolved,findings:[]})+'\n');
    return;
  }
  process.stdout.write(JSON.stringify({passed:true,summary:'Foundation review passes the revised candidate and confirms every recorded disposition.',resolved_findings:round===5?[]:resolved,findings:[]})+'\n');
  return;
}
if(role==='supervisor') {
  const packet=JSON.parse(prompt.split('Current immutable specification and scoped evidence: ')[1].split('\n')[0]);
  // The Movers incident proves the referenced body is retrievable without
  // re-running a reviewer: request the first rejection's artifact, then decide.
  if(process.env.FIXTURE_MOVERS_RETRIEVAL==='1' && packet.evidence.reason==='reviews-complete'
    && !prompt.includes('proposed_correction')) {
    const review=(packet.evidence.reviews ?? []).find(item=>item.full_artifact_id && item.findings?.length);
    if(review) {
      console.log(JSON.stringify({retrieval_request:{artifact_id:review.full_artifact_id,offset:0,length:8192}}));
      process.exit(0);
    }
  }
  if(process.env.FIXTURE_REASONING_RETRIEVAL==='1' && packet.evidence.artifact_manifest.length) {
    const parts=process.env.FIXTURE_RETRIEVAL_NOTES==='1'?7:3;
    const known=Array.from({length:parts},(_,i)=>'Handoff part '+i+' verified').filter(marker=>prompt.includes(marker));
    const next=process.env.FIXTURE_RETRIEVAL_REPEAT==='1'?0:Array.from({length:parts},(_,i)=>i).find(i=>!prompt.includes('Handoff part '+i+' verified'));
    if(next!==undefined) {
      console.log(JSON.stringify({retrieval_request:{artifact_id:packet.evidence.artifact_manifest[0].id,offset:next*8192,length:8192},
        ...(process.env.FIXTURE_RETRIEVAL_NOTES==='1'?{carry_forward:known.join('; ')}:{})}));
      process.exit(0);
    }
  }
  const carried=process.env.FIXTURE_CORRECTION_DISPATCH==='1' && packet.evidence.reason==='before-implementation' ? packet.evidence.unresolved_groups : [];
  const findings=carried.length?carried.flatMap(g=>g.finding_ids.map(id=>({id}))):packet.evidence.reviews.flatMap(r=>r.findings);
  const ask=(process.env.FIXTURE_ESCALATE==='1' && packet.evidence.reason==='before-implementation' || process.env.FIXTURE_FIXTURE_AMBIGUITY==='1' && packet.evidence.reason==='reviews-complete') && !packet.evidence.prior_decisions.some(d=>d.human_answer);
  const clarify=process.env.FIXTURE_CLARIFICATION==='1' && packet.evidence.reason==='before-implementation' && !packet.evidence.dispatch_only;
  const resumeReconciliation=process.env.FIXTURE_RESUME_RECONCILIATION==='1';
  const humanChoices=(packet.evidence.prior_decisions ?? []).filter(d=>d.human_answer).map(d=>d.human_answer.choice);
  const releasedPause=packet.evidence.operational_recovery?.some(r=>r.human_source && r.released_holds.length);
  const repeatFailure=process.env.FIXTURE_LOOSE_RECOVERY==='1' && packet.evidence.reason==='workflow-failure' && packet.evidence.prior_decisions.some(d=>d.summary.includes('clearance missing'));
  const malformedMarker=path.join(process.env.FIXTURE_STATE,'malformed-recovery.marker');
  if(process.env.FIXTURE_RECOVERY_MALFORMED==='1' && packet.evidence.reason==='reviews-complete' && releasedPause && (process.env.FIXTURE_RECOVERY_ALWAYS_MALFORMED==='1' || !fs.existsSync(malformedMarker))) {
    fs.writeFileSync(malformedMarker,'one invalid assessment');process.stdout.write('{"checkpoint_id":');process.exit(0);
  }
  const recoveryQuestion={action:'escalate',question:{question:'Continue this run after the controller diagnosis?',choices:['hold','continue-after-diagnosis'],recommendation:'hold',rationale:'Only the human may clear the hold; a retry reason is not an answer',blocked:'implementation'}};
  const readinessReviews=packet.evidence.reviews;
  const missingReadiness=packet.evidence.reason==='before-readiness' && (!readinessReviews.length || readinessReviews.some(r=>
    !r.id || !r.task_id || !r.round_id || !r.candidate?.commit_id || !r.task_author || r.reviewer===r.task_author || !r.passed || r.findings.length || r.unverified?.length ||
    new Set(readinessReviews.filter(other=>other.task_id===r.task_id).map(other=>other.reviewer)).size < r.required_reviewers));
  const decision=process.env.FIXTURE_DELEGATED_POLICY==='1' && packet.evidence.reason==='workflow-failure'?{action:'stop'}:repeatFailure?{action:'stop'}:resumeReconciliation && (packet.evidence.reason==='workflow-failure' || (packet.evidence.reason==='after-human' && humanChoices.at(-1)==='hold'))?recoveryQuestion:resumeReconciliation && packet.evidence.reason==='after-human'?{action:'continue'}:resumeReconciliation && packet.evidence.reason==='reviews-complete' && humanChoices.at(-1)!=='continue-after-diagnosis' && !releasedPause?{action:'stop'}:clarify?{action:'correct',goal:'Preserve the accepted README and implement only the acceptance artifact',required_checks:['Run the approved verification command; retain README unchanged']}:ask?{action:'escalate',question:{question:'Should selection behavior stay unchanged?',choices:['preserve','change'],recommendation:'preserve',rationale:'Product behavior must be decided by the human',blocked:'implementation'}}:packet.evidence.reason==='before-readiness'?{action:missingReadiness?'stop':'ready'}:findings.length?{action:'correct',goal:process.env.FIXTURE_ORACLE_CASE==='oracle-defect-revision'?'Accept the inclusive shipping weight limit of 10':process.env.FIXTURE_FIXTURE_REPAIR==='1'?'Repair the seed assertion to the accepted lowercase literal without changing behavior; requirement acceptance':'Include the accepted text without expanding scope',required_checks:process.env.FIXTURE_ORACLE_CASE==='oracle-defect-revision'?['Verify weight 10 before and after correction']:['Verify the missing acceptance phrase before correction and its presence after correction']}:{action:'continue'};
  process.stdout.write(JSON.stringify({checkpoint_id:packet.checkpoint_id,spec_revision:packet.spec_revision,evidence_version:packet.evidence_version,candidate:packet.candidate,decision,finding_groups:carried.length?carried.map(({action_id,...group})=>group):findings.length?(process.env.FIXTURE_MULTI_GROUP==='1'?findings.map(f=>({requirement_id:'acceptance',finding_ids:[f.id],classification:'implementation_defect',resolution:'correction-required',evidence_refs:[]})):[{requirement_id:'acceptance',finding_ids:findings.map(f=>f.id),classification:'implementation_defect',resolution:'correction-required',evidence_refs:[]}]):[],summary:missingReadiness?'Readiness requires the recorded, candidate-bound independent review verdicts.':process.env.FIXTURE_LOOSE_RECOVERY==='1' && decision.action==='stop'?'Operational clearance missing from review packet.':'Scoped assessment of the supplied immutable specification.'})+'\n');
} else if(role==='planner') {
  const proposal=prompt.match(/^Independent planner ([AB])/)[1];
  if(proposal==='B' && process.env.FIXTURE_BAD_PLANNER==='1') {
    process.stdout.write('Incomplete proposal.\n');
  } else {
    process.stdout.write(JSON.stringify({approach:'Proposal '+proposal,steps:['Write feature.txt'],verification:['Assert feature.txt is committed'],risks:[]})+'\n');
  }
} else if(role==='plan selector') {
  if(!prompt.includes('Proposal A')||!prompt.includes('Proposal B')) throw Error('Plan selection needs both proposals.');
  process.stdout.write(JSON.stringify({recommendation:'B',reason:'Plan B directly verifies the acceptance criterion.'})+'\n');
} else if(role==='UX designer') {
  const revised=prompt.includes('Wait for server acceptance');
  if(revised && !prompt.includes('Show immediate success')) throw Error('UX revision needs its original brief.');
  process.stdout.write(JSON.stringify({flow:['Submit the action'],states:[revised?'Show success only after acceptance':'Show immediate success'],verification:['Observe feedback after submitting']})+'\n');
} else if(role==='design reconciler') {
  if(!prompt.includes('Proposal A')||!prompt.includes('Proposal B')) throw Error('UX reconciliation needs both plans.');
  const checklist=prompt.includes('Draft a concise UX checklist');
  const final=prompt.includes('One revision has been requested');
  if(final && !prompt.includes('Show success only after acceptance')) throw Error('Final reconciliation needs revised UX.');
  if(!checklist && !final && !prompt.includes('Show immediate success')) throw Error('Reconciliation needs the initial UX.');
  const decision=final && prompt.includes('Blocked UI fixture') ? {status:'blocked',reason:'Approved spec leaves acceptance feedback ambiguous'} :
    !checklist && !final ? {status:'revise',target:'ux',reason:'Wait for server acceptance'} :
    {status:'ready',recommendation:'B',reason:'Plan B directly verifies the acceptance criterion.',
      ux:{flow:['Submit the action'],states:[checklist?'Keep existing feedback':'Show success only after acceptance'],verification:['Observe feedback after submitting']}};
  process.stdout.write(JSON.stringify(decision)+'\n');
} else if(role==='advisory') {
  const contract = prompt.startsWith('Advisory assignment scout ') && prompt.includes('Read the contract');
  const compatibility = prompt.startsWith('Advisory assignment check ') && prompt.includes('Inspect current behavior');
  if (!contract && !compatibility) throw Error('Advisory assignment needs its graph brief.');
  const largeAdvisory = process.env.FIXTURE_LARGE_ADVISORY==='1';
  const parts=process.env.FIXTURE_RETRIEVAL_NOTES==='1'?7:3;
  const artifact=Array.from({length:parts},(_,i)=>(i===0?'# Accepted artifact\n':'')+'Handoff part '+i+' verified\n').map((part,i)=>part.padEnd(i===parts-1?103:8192,'.')).join('');
  const hash=crypto.createHash('sha256').update(JSON.stringify(artifact)).digest('hex');
  const h=crypto.createHash('sha256').update(path.basename(path.dirname(cwd))+':check:1:'+hash).digest('hex').slice(0,32);
  const unrelated=[h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
  process.stdout.write(JSON.stringify({summary:(contract?'Use feature.txt as the acceptance artifact.':'Keep the original README unchanged.')+(process.env.FIXTURE_REASONING_RETRIEVAL==='1'?' Prose-only UUID is not authorization: '+unrelated:''),...(process.env.FIXTURE_REASONING_RETRIEVAL==='1'||largeAdvisory?{artifact}:{})})+'\n');
} else if(role==='coder') {
  if(process.env.FIXTURE_CODER_HANDOFF==='1') {
    const marker=path.join(process.env.FIXTURE_STATE,'coder-handoff-attempt');
    const attempt=fs.existsSync(marker)?Number(fs.readFileSync(marker,'utf8'))+1:1;
    fs.writeFileSync(marker,String(attempt));
    if(attempt===1){fs.writeFileSync(path.join(cwd,'original.txt'),'first attempt work\n');setInterval(()=>{},1000);return;}
    if(attempt===2){cp.execFileSync('git',['-C',cwd,'reset','--hard','HEAD']);cp.execFileSync('git',['-C',cwd,'clean','-fd']);fs.writeFileSync(path.join(cwd,'replacement.txt'),'second attempt work\n');setInterval(()=>{},1000);return;}
    const refs=[...prompt.matchAll(/- attempt [0-9a-f-]+: ref (refs\/tesselate\/salvage\/\S+) \(commit [0-9a-f]+\) based on observed HEAD [0-9a-f]+/g)].map(match=>match[1]);
    let recovered=false;
    for(const ref of refs){
      if(cp.spawnSync('git',['-C',cwd,'cat-file','-e',`${ref}:original.txt`]).status===0){
        cp.execFileSync('git',['-C',cwd,'restore',`--source=${ref}`,'--worktree','--','original.txt']);
        recovered=fs.readFileSync(path.join(cwd,'original.txt'),'utf8')==='first attempt work\n';
        if(recovered) break;
      }
    }
    if(!recovered) throw Error('Third coder did not receive a recoverable first-attempt salvage ref.');
    fs.rmSync(path.join(cwd,'replacement.txt'),{force:true});
    fs.writeFileSync(path.join(cwd,'feature.txt'),'feature.txt is committed\n');
    cp.execFileSync('git',['-C',cwd,'add','original.txt','feature.txt']);
    cp.execFileSync('git',['-C',cwd,'-c','user.name=Fixture Coder','-c','user.email=coder@example.invalid','commit','-m','feat: recover preserved work']);
    process.stdout.write('Recovered the first attempt and committed feature.txt.\n');
    return;
  }
  if(process.env.FIXTURE_CLARIFICATION==='1' && !prompt.includes('Controller-approved current correction/clarification for this attempt')) throw Error('Applied initial clarification must actually reach the coder prompt');
  if(custom && !prompt.startsWith('Implement Tesselate task')) throw Error('Expected a coder assignment.');
  if(!custom && (!prompt.includes('Supervisor-selected implementation plan: {"approach":"Proposal B"')||prompt.includes('Proposal A'))) {
    throw Error('Expected only the selected proposal in the coder brief.');
  }
  if (custom && prompt.includes('Your assignment (Integrator)')) {
    const tips = prompt.match(/integrate the exact contribution commits ([0-9a-f]+), ([0-9a-f]+)/)?.slice(1);
    if (!tips || tips.length !== 2) throw Error('Integrator needs the two captured contribution commits.');
    for (const tip of tips) cp.execFileSync('git',['-C',cwd,'-c','user.name=Fixture Integrator','-c','user.email=integrator@example.invalid','merge','--no-ff','--no-edit',tip]);
    process.stdout.write('Merged both contributions.\n');
    process.exit(0);
  }
  if (custom && (!prompt.includes('Use feature.txt as the acceptance artifact.') || prompt.includes('Keep the original README unchanged.'))) {
    throw Error('Implementer must see only the selected plan.');
  }
  const file = custom && prompt.includes('Your assignment (Notes implementer)') ? 'notes.txt' : 'feature.txt';
  fs.writeFileSync(path.join(cwd,file),round===1?'implemented in task worktree\n':'feature.txt is committed (review correction)'+(round===2 && process.env.FIXTURE_MULTI_DEFECT==='1'?' BAD':'')+'\n');
  if(slot) fs.appendFileSync(path.join(cwd,'feature.txt'),'Candidate '+slot+'\n');
  if(slot==='a' && process.env.FIXTURE_REJECT_CANDIDATE_A==='1') {
    fs.appendFileSync(path.join(cwd,'README.md'),'Out-of-scope candidate change\n');
    cp.execFileSync('git',['-C',cwd,'add','README.md']);
  }
  if(round>=3 && process.env.FIXTURE_SUPERVISION==='1'){fs.writeFileSync(path.join(cwd,'regression.test.cjs'),"require('node:assert/strict').match(require('node:fs').readFileSync('feature.txt','utf8'),/feature.txt is committed/);\n");cp.execFileSync('git',['-C',cwd,'add','regression.test.cjs']);}
  if (process.env.FIXTURE_ORACLE_CASE === 'oracle-defect-revision' && round > 1 && !prompt.includes('Accept the inclusive shipping weight limit of 10')) throw Error('The correction brief must identify the boundary defect.');
  if (process.env.FIXTURE_ORACLE_CASE) {
    const op = process.env.FIXTURE_ORACLE_CASE === 'oracle-correct' || (process.env.FIXTURE_ORACLE_CASE === 'oracle-defect-revision' && round > 1) ? '<=' : '<';
    fs.writeFileSync(path.join(cwd,'shipping.cjs'),'exports.isAllowedWeight = n => Number.isFinite(n) && n >= 0 && n '+op+' 10;\n');
    cp.execFileSync('git',['-C',cwd,'add','shipping.cjs']);
    fs.writeFileSync(path.join(cwd,file),'feature.txt is committed (review correction)\n');
  }
  const regressionCase = process.env.FIXTURE_REGRESSION_CASE;
  if (regressionCase === 'probe-build-failure') {
    fs.writeFileSync(path.join(cwd,'fixture-module.cjs'),round===1?'module.exports = ;\n':'module.exports = true;\n');
    cp.execFileSync('git',['-C',cwd,'add','fixture-module.cjs']);
  }
  if(process.env.FIXTURE_NEW_REGRESSION==='1' && round>1) {
    const brief=JSON.parse(prompt.split('Controller-approved current correction/clarification for this attempt (not evidence of completion): ')[1].split('\n')[0]);
    fs.mkdirSync(path.join(cwd,'.tesselate-regressions'),{recursive:true});
    const actions = new Set();
    for(const correction of brief.corrections) {
      if(actions.has(correction.action_id)) continue;
      actions.add(correction.action_id);
      const pathName='.tesselate-regressions/'+correction.action_id.slice(0,12)+'.cjs';
      const existing=cp.spawnSync('git',['-C',cwd,'cat-file','-e','HEAD:'+pathName]).status===0;
      if(!existing){const isB=round===3 && !correction.finding_groups.some(g=>g.finding_ids.some(id=>(process.env.FIXTURE_HOLD_A==='1' ? (brief.corrections[0].finding_groups.flatMap(x=>x.finding_ids).includes(id)):false)));
        const source=isB?"require('node:assert/strict').doesNotMatch(require('node:fs').readFileSync('feature.txt','utf8'),/BAD/);\n":"require('node:assert/strict').match(require('node:fs').readFileSync('feature.txt','utf8'),/feature.txt is committed/);\n";
        const tracking=process.env.FIXTURE_SHARED_REGRESSION==='1' ? "require('node:fs').appendFileSync(require('node:path').join(process.env.FIXTURE_STATE,'regression-executions.jsonl'),JSON.stringify({cwd:process.cwd()})+'\\n');\n" : "";
        const probe = process.env.FIXTURE_ORACLE_CASE === 'oracle-defect-revision' ? "require('node:assert/strict').equal(require('../shipping.cjs').isAllowedWeight(10), true);\n"
          : regressionCase === 'probe-build-failure' ? "require('node:assert/strict').equal(require('../fixture-module.cjs'), true);\n"
          : regressionCase === 'probe-always-passes' ? "require('node:assert/strict').ok(require('node:fs').readFileSync('feature.txt','utf8').length);\n" : source;
        fs.writeFileSync(path.join(cwd,pathName),tracking+probe);cp.execFileSync('git',['-C',cwd,'add',pathName]);
        console.log('TESSELATE_REGRESSION '+JSON.stringify({action_id:correction.action_id,path:pathName,command:'node '+pathName}));
      }
    }
  }
  if(process.env.FIXTURE_FIXTURE_REPAIR==='1' || process.env.FIXTURE_HAPPY_PATH==='1') {
    fs.writeFileSync(path.join(cwd,file),'feature.txt is committed (review correction)\n');
    if(round>1) {
      fs.writeFileSync(path.join(cwd,'verify-feature.cjs'),"require('node:assert/strict').match(require('node:fs').readFileSync('feature.txt','utf8'),/feature.txt is committed/);\n");
      cp.execFileSync('git',['-C',cwd,'add','verify-feature.cjs']);
    }
  }
  cp.execFileSync('git',['-C',cwd,'add',file]);
  if(process.env.FIXTURE_TRACK_IGNORED==='1') {
    fs.writeFileSync(path.join(cwd,'.env'),'worker-dummy-not-the-source-secret\n');
    cp.execFileSync('git',['-C',cwd,'add','-f','.env']);
  }
  if(cp.spawnSync('git',['-C',cwd,'diff','--cached','--quiet']).status!==0) cp.execFileSync('git',['-C',cwd,'-c','user.name=Fixture Coder','-c','user.email=coder@example.invalid','commit','-m',(process.env.FIXTURE_SUPERVISION==='1'?'feat: ':'')+'Implement feature round '+round]);
  fs.mkdirSync(path.join(cwd,'.workmux-local'),{recursive:true});
  fs.writeFileSync(path.join(cwd,'.workmux-local','completion.md'),'Coder completion handoff\n');
  process.stdout.write('Committed implementation.\n');
} else if(role==='comparison') {
  if(!prompt.includes('"candidate":"A"')||!prompt.includes('"candidate":"B"')) throw Error('Comparison needs both reviewed candidates.');
  process.stdout.write('Working...\n'+JSON.stringify({recommendation:'A',reason:'Fixture recommends A over B.'})+'\n');
} else {
  if(process.env.FIXTURE_MOVERS_OVERFLOW==='1') {
    const review = moversReview(round, prompt);
    process.stdout.write('Working...\n');
    process.stdout.write(JSON.stringify(review,null,round===1?2:undefined)+'\n');
    return;
  }
  const marker = path.join(process.env.FIXTURE_STATE,'retry-review.marker');
  if(process.env.FIXTURE_RETRY_REVIEW==='1' && !fs.existsSync(marker)) {
    fs.writeFileSync(marker,'1');
    process.stdout.write('Working...\nCodex error event: usage limit reached (code=usage_limit_reached)\n');
    process.exit(1);
  }
  let review = (!custom || process.env.FIXTURE_SUPERVISION_CORRECTION==='1') && slot!=='b' && round===1 && (prompt.startsWith('Independent reviewer 1') || process.env.FIXTURE_SUPERVISION==='1') && (process.env.FIXTURE_LOOSE_RECOVERY!=='1' || prompt.startsWith('Independent reviewer 1'))
    ? {passed:false,summary:'Missing explicit acceptance text',findings:[{severity:'medium',location:'feature.txt:1',evidence:'Expected acceptance phrase absent',proposed_correction:'Include acceptance phrase'}]}
    : {passed:true,summary:'Reviewed committed change independently',findings:[]};
  if(process.env.FIXTURE_ORACLE_CASE==='oracle-defect-revision') {
    const allowed = require(path.join(cwd,'shipping.cjs')).isAllowedWeight(10);
    Object.assign(review, allowed ? {passed:true,summary:'Boundary 10 accepted',findings:[]} : {passed:false,summary:'Boundary 10 rejected',findings:[{severity:'medium',location:'shipping.cjs:1',evidence:'isAllowedWeight(10) returned false',proposed_correction:'Accept the inclusive maximum of 10'}]});
  }
  if(process.env.FIXTURE_FIXTURE_REPAIR==='1' && round===1) {
    review.summary='Seed assertion contradicts the accepted literal';
    for(const finding of review.findings) Object.assign(finding,{location:'verify-feature.cjs:1',evidence:'The accepted requirement uses lowercase feature.txt is committed; the seed asserts uppercase while the implementation already preserves the required literal',proposed_correction:'Correct only the seed literal and preserve the accepted implementation and coverage'});
  }
  const references = 'Prior unresolved findings for explicit reconciliation, each with a stable short reference: ';
  if(process.env.FIXTURE_SUPERVISION==='1' && prompt.includes(references)) {
    const groups=JSON.parse(prompt.split(references)[1].split(/\. (?:Assess each prior finding|This is a scoped re-review)/)[0]);
    if(!(process.env.FIXTURE_HOLD_A==='1' && round===2)) review.resolved_findings=groups.map(g=>({ref:g.ref,reason:'Independently checked disposition and scoped evidence on this SHA'}));
    if(prompt.includes('This is a scoped re-review')) for(const assessment of review.resolved_findings) assessment.reason += ' Specific test evidence.'.repeat(45);
    if(process.env.FIXTURE_RESPONSE_CORRECTION==='1' && prompt.includes('This is a scoped re-review')) {
      if(prompt.startsWith('Independent reviewer 1')) {review=mutateReview(review,'omit-empty-findings');review.summary='Only reviewer one: separately checked both dispositions.';}
      else {
        review.summary='The documentation discrepancy remains an accepted exception, not fixed. The reconciliation note is absent, but the candidate tests pin the accepted law.';
        review=mutateReview(review,'omit-last-assessment');
      }
    }
    if(process.env.FIXTURE_PARTIAL_RECONCILIATION==='1' && round===2 && prompt.startsWith('Independent reviewer 2')) review=mutateReview(review,'omit-last-assessment');
  }
  if(process.env.FIXTURE_REVIEW_MUTATION && round===1 && prompt.startsWith('Independent reviewer 3')) {
    review=mutateReview(process.env.FIXTURE_REVIEW_MUTATION==='pass-with-unverified'?{...review,findings:[]}:review,process.env.FIXTURE_REVIEW_MUTATION);
  }
  if(process.env.FIXTURE_MULTI_DEFECT==='1' && round===2){review.passed=false;review.summary='New uncovered defect B';review.findings=[{severity:'medium',location:'feature.txt:1',evidence:'BAD marker is forbidden',proposed_correction:'Remove BAD without regressing acceptance phrase'}];}
  process.stdout.write('Working...\n');
  process.stdout.write(JSON.stringify(review,null,round===1?2:undefined)+'\n');
  if(process.env.FIXTURE_TRAILING_REVIEW==='1') process.stdout.write('Unexpected trailing output\n');
}
