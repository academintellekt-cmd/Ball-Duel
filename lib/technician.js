const fs=require('fs'),path=require('path'),{EventEmitter}=require('events');
const {targetMask}=require('./ball-duel-engine');
const {validKey}=require('./gamepad-input');
const LANGUAGES=['ru','en','de','fr','zh','ja'];
const portName=value=>String(value).toUpperCase().replace(/^OFF$/,'off').replace(/^AUTO$/,'auto');
const blankRow=()=>Array(10).fill(null);
class Technician extends EventEmitter{
  constructor({file,preview=false,language='ru',ports=['auto','auto'],gamepad={}}={}){
    super();this.file=file;this.swapPlayers=!!gamepad.swapPlayers;
    this.settings={language,ports:preview?['off','off']:ports,buttons:null,channels:[0,1].map(()=>[0,1,2,3,4]),invertInputs:[!!gamepad.invertInputs,!!gamepad.invertInputs],sideSwap:false};
    this.staff=null;this.blocked=false;this.counters=[Array(10).fill(0),Array(10).fill(0)];this.calibration=null;this.error='';this.ports=[];this.led=[{connected:false},{connected:false}];this.devices=[];this.active=[];this.initialized=false;this.sideTest=null;
    if(file&&fs.existsSync(file)){try{const saved=JSON.parse(fs.readFileSync(file,'utf8'));saved.sideSwap=saved.sideSwap===true;try{this.validate({...this.settings,...saved});this.settings={...this.settings,...saved}}catch{const legacy={...this.settings};for(const key of['language','ports','channels','invertInputs'])if(saved[key]!==undefined)legacy[key]=saved[key];legacy.buttons=null;this.validate(legacy);this.settings=legacy;this.error='RECALIBRATION_REQUIRED'}}catch{this.error='SETTINGS_INVALID'}}
  }
  validate(s){
    if(s.buttons!==null){
      if(!Array.isArray(s.buttons)||s.buttons.length!==2)throw Error('Invalid buttons');
      for(const row of s.buttons){
        if(!Array.isArray(row)||row.length!==10)throw Error('Invalid buttons');
        const keys=row.filter(Boolean);
        if(new Set(keys).size!==keys.length||keys.some(key=>!validKey(key)))throw Error('Invalid buttons');
      }
    }
    for(const[key,size,max]of[['channels',5,4]])if(!Array.isArray(s[key])||s[key].length!==2||s[key].some(row=>!Array.isArray(row)||row.length!==size||new Set(row).size!==size||row.some(n=>!Number.isInteger(n)||n<0||n>max)))throw Error('Invalid '+key);
    if(!Array.isArray(s.ports)||s.ports.length!==2||s.ports.some(p=>!/^(off|auto|COM[1-9]\d*)$/i.test(p))||s.ports[0]===s.ports[1]&&!['off','auto'].includes(s.ports[0]))throw Error('Invalid COM ports');
    if(!LANGUAGES.includes(s.language)||!Array.isArray(s.invertInputs)||s.invertInputs.length!==2||s.invertInputs.some(v=>typeof v!=='boolean')||typeof s.sideSwap!=='boolean')throw Error('Invalid settings');
  }
  save(patch){const next={...this.settings,...patch};this.validate(next);if(this.file){fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(next,null,2)+'\n');fs.renameSync(tmp,this.file)}this.settings=next;this.emit('settings',next)}
  rememberPort(stand,port){if(this.settings.ports[stand]!=='auto')return;const ports=[...this.settings.ports];ports[stand]=portName(port);this.save({ports})}
  snapshot(){return{staff:this.staff,blocked:this.blocked,settings:this.settings,counters:this.counters.map(row=>[...row]),calibration:this.calibration,error:this.error,ports:this.ports,led:this.led,devices:this.devices,sideTest:this.sideTest}}
  publish(){this.emit('change',this.snapshot())}
  gateway({staff=null,blocked=this.blocked,error=''}={}){
    const was=!!this.staff;this.staff=staff?.role==='technician'?staff:null;this.blocked=!!blocked;this.error=error;
    if(this.staff&&!was){this.counters.forEach(row=>row.fill(0));this.emit('enter')}
    if(!this.staff)this.sideTest=null;
    if(!this.staff&&was)this.cancelCalibration();this.publish();
  }
  cancelCalibration(){this.calibration=null;this.emit('calibrate',-1,-1,-1)}
  ledStatus(stand,status){this.led[stand]=status;if(this.calibration?.stand===stand&&!status.connected){this.calibration=null;this.error='LED_NOT_CONNECTED';this.emit('calibrate',-1,-1,-1)}}
  confirmCalibration(){/* The Lightning wizard confirms the physical button, not an LED ACK. */}
  fallbackButtons(devices=this.devices){
    const rows=[blankRow(),blankRow()],ordered=this.swapPlayers?[...devices].reverse():devices;
    ordered.slice(0,2).forEach((device,stand)=>{
      try{const base=JSON.parse(device);for(let i=0;i<10;i++)rows[stand][i]=JSON.stringify([...base,`button:${i}`])}catch{}
    });
    return rows;
  }
  effectiveButtons(){return this.settings.buttons||this.fallbackButtons(this.devices)}
  input(frame){
    if(!frame||!Array.isArray(frame.active)||!Array.isArray(frame.devices)||frame.active.length>256||frame.devices.length>16||frame.active.some(key=>!validKey(key)))return;
    const active=[...new Set(frame.active)].sort(),devices=[...new Set(frame.devices)].sort();
    const previous=this.active,disconnected=this.devices.some(device=>!devices.includes(device));
    this.active=active;this.devices=devices;
    if(!this.initialized){this.initialized=true;this.publish();return}
    const pressed=active.filter(key=>!previous.includes(key));
    if(this.calibration){
      const c=this.calibration;
      if(disconnected){this.cancelCalibration();this.error='USB_CONTROLLER_LOST'}
      else{
        const blocked=(c.blocked||[]).filter(key=>active.includes(key));c.blocked=blocked;
        if(pressed.some(key=>c.buttons.includes(key)))this.error='SENSOR_USED';
        const candidate=pressed.find(key=>key.includes('"button:')&&!c.buttons.includes(key)&&!blocked.includes(key));
        if(candidate){
          const buttons=[...c.buttons,candidate];this.error='';
          if(buttons.length===10){
            const rows=(this.settings.buttons||this.fallbackButtons(devices)).map(row=>[...row]);
            const channels=this.settings.channels.map(row=>[...row]);
            rows[c.stand]=buttons;channels[c.stand]=[0,1,2,3,4];
            this.save({buttons:rows,channels});this.counters[c.stand].fill(0);this.calibration=null;this.emit('pulse',c.stand,0);this.emit('calibrate',-1,-1,-1);
          }else{
            this.calibration={...c,step:c.step+1,buttons,blocked,ready:true};
            this.emit('calibrate',c.stand,Math.floor((c.step+1)/2),(c.step+1)%2);
          }
        }
      }
      this.publish();return;
    }
    const rows=this.effectiveButtons();const rings=[[],[]];
    for(const key of pressed){
      for(let stand=0;stand<2;stand++){
        const slot=rows[stand].indexOf(key);if(slot<0)continue;
        if(this.staff)this.counters[stand][slot]=(this.counters[stand][slot]+1)%16;
        const ring=Math.floor(slot/2);if(!rings[stand].includes(ring))rings[stand].push(ring);
      }
    }
    for(let stand=0;stand<2;stand++)for(const ring of rings[stand]){
      if(this.staff)this.emit('pulse',stand,ring);else if(!this.blocked)this.emit('hit',stand,ring);
    }
    if(this.staff||disconnected)this.publish();
  }
  command(x){
    if(!this.staff)throw Error('Technician bracelet required');this.error='';
    const stand=()=>{if(!Number.isInteger(x.stand)||x.stand<0||x.stand>1)throw Error('Invalid stand');return x.stand};
    if(x.type==='cancel')this.cancelCalibration();
    else if(x.type==='port'){const ports=[...this.settings.ports];ports[stand()]=portName(x.port);this.save({ports});this.cancelCalibration();this.emit('port',x.stand,ports[x.stand])}
    else if(x.type==='invert'){const invertInputs=[...this.settings.invertInputs];invertInputs[stand()]=!!x.value;this.save({invertInputs});if(this.calibration)this.cancelCalibration()}
    else if(x.type==='language')this.save({language:x.language});
    else if(x.type==='side-swap'){this.save({sideSwap:!!x.value});this.emit('side-swap',this.settings.sideSwap)}
    else if(x.type==='side-test'){this.sideTest=['left','right'].includes(x.side)?x.side:null;this.emit('side-test',this.sideTest)}
    else if(x.type==='calibrate'){
      stand();if(!this.led[x.stand].connected)throw Error('LED_NOT_CONNECTED');
      this.calibration={stand:x.stand,step:0,buttons:[],blocked:[...this.active],ready:true};this.emit('calibrate',x.stand,0,0);
    }else if(x.type==='target'){
      stand();if(!Number.isInteger(x.ring)||x.ring<0||x.ring>4)throw Error('Invalid target');
      if(this.calibration)throw Error('CALIBRATION_ACTIVE');this.emit('pulse',x.stand,x.ring);
    }else if(['close','block','unblock'].includes(x.type))this.emit('gateway-command',x.type);
    else if(x.type==='ports')this.emit('ports');else throw Error('Unknown technician command');
    this.publish();return this.snapshot();
  }
}
class Lighting{
  constructor(send,technician){this.send=send;this.technician=technician;this.state={phase:'lobby'};this.phase=null;
    technician.on('pulse',(stand,ring)=>send(stand,`CHASE ${technician.settings.channels[stand][ring]+1}`));
    technician.on('calibrate',(stand,ring,half)=>{for(let s=0;s<2;s++)send(s,s===stand?`CAL ${ring+1} ${half+1}`:'CAL 0')});
    technician.on('change',()=>this.update(this.state));
  }
  command(stand,command){
    if(this.technician.staff||this.technician.blocked)return;const side=this.technician.settings.sideSwap?1-stand:stand,channels=this.technician.settings.channels[side];
    if(/^SET [BOGRY]{5}$/.test(command)){const physical=Array(5);channels.forEach((channel,ring)=>physical[channel]=command[4+ring]);command='SET '+physical.join('')}
    else if(/^(HIT|FLASH) [1-5] [BOGRYW](?: [1-9])?$/.test(command))command=command.replace(/^(HIT|FLASH) ([1-5])/,(_m,type,n)=>`${type} ${channels[Number(n)-1]+1}`);
    else if(/^ANIM \d+$/.test(command)){const mask=Number(command.slice(5));if(mask>31)return;command='ANIM '+channels.reduce((out,physical,ring)=>out|(mask&(1<<ring)?1<<physical:0),0)}
    this.send(side,command);
  }
  update(state,force=false){
    this.state=state;const tech=this.technician,swap=!!tech.settings.sideSwap;let phase=tech.sideTest?`side-${tech.sideTest}`:tech.staff?'technician':tech.blocked?'blocked':state.phase;
    if(['gameover','results','leaderboard'].includes(phase))phase=`result-${state.scores?.[0]===state.scores?.[1]?2:state.scores?.[0]>state.scores?.[1]?0:1}`;
    if(!force&&this.phase===phase)return;this.phase=phase;
    if(tech.sideTest){const side=swap?1:0;this.send(side,'IDLE W');this.send(1-side,'IDLE X');return}
    for(let s=0;s<2;s++){
      const side=swap?1-s:s;
      this.send(side,'CAL 0');this.send(side,'PULSE 0');this.send(side,'ANIM 0');
      if(phase==='game'&&state.rings?.[s]){
        this.command(s,'SET '+state.rings[s].map(c=>({blue:'B',orange:'O',green:'G',red:'R',yellow:'Y'})[c]).join(''));
        this.command(s,'ANIM '+targetMask(state.mode,state.rings[s]));
      }else this.send(side,`IDLE ${phase.startsWith('result-')?(phase==='result-2'?'W':Number(phase.slice(-1))===s?'G':'R'):['lobby','technician'].includes(phase)?(s?'O':'B'):'X'}`);
    }
    if(phase==='technician'&&tech.calibration){const c=tech.calibration;this.send(c.stand,`CAL ${Math.floor(c.step/2)+1} ${c.step%2+1}`)}
  }
}
module.exports={Technician,Lighting};
