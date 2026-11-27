const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const{Technician,Lighting}=require('../lib/technician');
const staff={role:'technician',name:'Техник'};
const device=(id,ordinal=0)=>JSON.stringify([id,ordinal]);
const key=(id,ordinal,button)=>JSON.stringify([id,ordinal,`button:${button}`]);
const devices=[device('USB-A'),device('USB-B')];
function frame(active=[],list=devices){return{active:active.map(x=>typeof x==='string'?x:JSON.stringify(x)),devices:list}}
function fresh(t){t.input(frame([]));return t}
test('default fallback binds the first controller to stand 1 and the second to stand 2',()=>{
  const t=fresh(new Technician()),hits=[];t.on('hit',(...x)=>hits.push(x));
  t.input(frame([key('USB-A',0,0)]));t.input(frame([key('USB-A',0,1)]));
  t.input(frame([key('USB-B',0,8)]));
  assert.deepEqual(hits,[[0,0],[0,0],[1,4]]);
  t.input(frame([key('USB-A',0,0),key('USB-A',0,1)]));assert.equal(hits.length,4,'two sensors of one ring are one hit');
});
test('technician input increments the exact sensor counter and pulses its ring',()=>{
  const t=new Technician(),commands=[];new Lighting((...x)=>commands.push(x),t);t.settings.channels[1]=[4,3,2,1,0];t.gateway({staff});fresh(t);commands.length=0;
  t.input(frame([key('USB-B',0,6)]));
  assert.equal(t.counters[1][6],1);assert.equal(t.counters[1][7],0);assert.deepEqual(commands,[[1,'CHASE 2']]);
});
function startSetup(stand=0){const t=new Technician(),commands=[];new Lighting((...x)=>commands.push(x),t);t.gateway({staff});t.ledStatus(stand,{connected:true});t.command({type:'calibrate',stand});fresh(t);return{t,commands}}
function press(t,id,button,list=devices){t.input(frame([key(id,0,button)],list));t.input(frame([],list))}
test('ten illuminated halves bind their sensors and commit the whole stand atomically',()=>{
  const{t,commands}=startSetup(0),before=JSON.parse(JSON.stringify(t.settings));
  t.settings.channels[0]=[4,3,2,1,0];const mapping=[15,16,8,9,6,7,4,5,2,3];
  for(let step=0;step<10;step++){
    assert.equal(t.calibration.step,step);assert(commands.some(x=>x[0]===0&&x[1]===`CAL ${Math.floor(step/2)+1} ${step%2+1}`));
    t.input(frame([key('USB-A',0,mapping[step])]));
    if(step<9){assert.equal(t.calibration.step,step+1,'the first new sensor advances the wizard');assert.deepEqual(t.settings.buttons,before.buttons,'partial calibration never alters saved inputs')}
  }
  assert.equal(t.calibration,null);assert.equal(t.settings.buttons[0].length,10);
  assert.deepEqual(t.settings.buttons[0].map(value=>JSON.parse(value)[2]),mapping.map(button=>`button:${button}`));assert.deepEqual(t.settings.channels[0],[0,1,2,3,4]);
  assert(commands.some(x=>x[0]===0&&x[1]==='CHASE 1'));
});
test('setup blocks a reused sensor, ignores extra active inputs and cancels on disconnect',()=>{
  const{t}=startSetup();press(t,'USB-A',0);assert.equal(t.calibration.step,1);
  t.input(frame([key('USB-A',0,0)]));assert.equal(t.error,'SENSOR_USED');assert.equal(t.calibration.step,1);
  t.input(frame([]));
  t.input(frame([key('USB-A',0,1),key('USB-A',0,2)]));assert.equal(t.calibration.step,2,'the first new sensor wins');
  t.input(frame([], [devices[0]]));assert.equal(t.calibration,null);assert.equal(t.error,'USB_CONTROLLER_LOST');
});
test('cancellation and a disconnected Arduino keep the previous completed calibration',()=>{
  const{t}=startSetup(),saved=JSON.parse(JSON.stringify(t.settings));t.input(frame([key('USB-A',0,23)]));t.command({type:'cancel'});assert.deepEqual(t.settings,saved);
  t.command({type:'calibrate',stand:0});t.ledStatus(0,{connected:false});assert.equal(t.calibration,null);assert.deepEqual(t.settings,saved);assert.throws(()=>t.command({type:'calibrate',stand:0}));
});
test('calibration saves controller identity and survives a reconnect in another order',()=>{
  const{t}=startSetup(1);for(let step=0;step<10;step++)press(t,'USB-B',step);
  assert.equal(t.calibration,null);const keys=t.settings.buttons[1];assert(keys.every(value=>{const parsed=JSON.parse(value);return parsed[0]==='USB-B'&&parsed[2].startsWith('button:')}));
  const hits=[];t.on('hit',(...x)=>hits.push(x));t.gateway({staff:null});t.input(frame([]));t.input(frame([keys[0]]));assert.deepEqual(hits,[[1,0]]);
});
test('ports, inversion and language persist independently for both stands',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ball-tech-')),file=path.join(dir,'settings.json');try{const t=new Technician({file});t.gateway({staff});t.command({type:'port',stand:0,port:'com7'});t.command({type:'port',stand:1,port:'COM8'});assert.throws(()=>t.command({type:'port',stand:1,port:'COM7'}));t.command({type:'invert',stand:1,value:true});t.command({type:'language',language:'en'});const loaded=new Technician({file});assert.deepEqual(loaded.settings,t.settings)}finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('result lighting names the owner of each physical stand',()=>{const t=new Technician(),commands=[],l=new Lighting((...x)=>commands.push(x),t);l.update({phase:'results',scores:[3,1]});assert(commands.some(x=>x[0]===0&&x[1]==='IDLE G'));assert(commands.some(x=>x[0]===1&&x[1]==='IDLE R'));t.gateway({staff});commands.length=0;l.command(0,'SET GGGGG');assert.equal(commands.length,0)});
test('entering or resuming a round restores its target colors after leaving idle',()=>{const t=new Technician(),commands=[],l=new Lighting((...x)=>commands.push(x),t);t.settings.channels[0]=[4,3,2,1,0];l.update({phase:'game',rings:[['blue','green','red','yellow','orange'],Array(5).fill('green')],greenBonus:[true,false]});assert.deepEqual(commands.filter(x=>x[0]===0).slice(-2),[[0,'SET OYRGB'],[0,'ANIM 26']]);assert.deepEqual(commands.filter(x=>x[0]===1).slice(-2),[[1,'SET GGGGG'],[1,'ANIM 31']])});
test('shared firmware discovery saves COM assignments for the next launch',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ball-ports-')),file=path.join(dir,'settings.json');
  try{const t=new Technician({file});t.rememberPort(0,'com7');t.rememberPort(1,'COM8');assert.deepEqual(new Technician({file}).settings.ports,['COM7','COM8']);t.rememberPort(0,'COM9');assert.deepEqual(t.settings.ports,['COM7','COM8']);const duplicate=new Technician();duplicate.rememberPort(0,'COM7');assert.throws(()=>duplicate.rememberPort(1,'COM7'));assert.deepEqual(duplicate.settings.ports,['COM7','auto'])}finally{fs.rmSync(dir,{recursive:true,force:true})}
});
