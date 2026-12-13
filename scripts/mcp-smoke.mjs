import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const entry=fileURLToPath(new URL('../bin/map-animation-mcp.mjs',import.meta.url));
const child=spawn(process.execPath,[entry],{stdio:['pipe','pipe','inherit'],windowsHide:true});
const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
let id=0;
const inbox=new Map();
lines.on('line', line=>{
  let msg;
  try {msg=JSON.parse(line);} catch(e) {for(const {reject} of inbox.values())reject(e);return;}
  const next=inbox.get(msg.id);
  if(next){inbox.delete(msg.id);next.resolve(msg);}
});
child.on('exit', code=>{for(const {reject} of inbox.values())reject(new Error('Server exited '+code));});
async function rpc(method,params){
  const i=++id;
  const timer=AbortSignal.timeout(15000);
  const p=new Promise((resolve,reject)=>{
    inbox.set(i,{resolve,reject});
    timer.addEventListener('abort',()=>{if(inbox.delete(i))reject(new Error('Timed out '+method));},{once:true});
  });
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:i,method,params})+'\n');
  const msg=await p;
  assert.equal(msg.jsonrpc,'2.0');
  assert.ok(!msg.error,JSON.stringify(msg.error));
  return msg.result;
}
const call=(name,args)=>rpc('tools/call',{name,arguments:args});
const read=async (n,a)=>{const r=await call(n,a);assert.ok(!r.isError,JSON.stringify(r.structuredContent));return r.structuredContent;};
try{
  const init=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'map-smoke',version:'1'}});
  assert.equal(init.protocolVersion,'2025-11-25');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.equal((await rpc('tools/list')).tools.length,6);
  assert.equal((await read('map_capabilities',{})).offline,true);
  assert.ok((await read('map_search_cities',{query:'Jeddah'})).results.length);
  assert.ok((await read('map_plan',{from:'Jeddah',to:'Istanbul'})).plan.distanceKm>1000);
  assert.equal((await call('map_render',{from:'Jeddah',to:'Istanbul',output:'elsewhere.mp4'})).isError,true);
  assert.equal((await call('map_job',{jobId:'missing'})).structuredContent.error.code,'JOB_NOT_FOUND');
  console.log('Passed MCP handshake, tools, offline city lookup, route plan, and input limits.');
  if(process.argv.includes('--render')){
    const job=await read('map_render',{from:'Jeddah',to:'Istanbul',duration:2,resolution:'720p',fps:24,quality:'draft',theme:'realistic'});
    const deadline=Date.now()+210000;
    while(Date.now()<deadline){
      const j=await read('map_job',{jobId:job.id});
      if(j.status==='done'){
        const r=j.result;
        assert.equal(r.frames,48);
        assert.equal(r.missingTiles,0);
        assert.ok(statSync(r.output).size>1000);
        assert.ok(statSync(r.sidecar).size>100);
        assert.equal(r.probe?.frames,48);
        console.log(JSON.stringify(r));
        break;
      }
      if(j.status==='failed'||j.status==='cancelled') throw new Error(JSON.stringify(j));
      await wait(2500);
    }
    const finish=await read('map_job',{jobId:job.id});
    if(finish.status!=='done') {await read('map_cancel',{jobId:job.id});throw new Error('Render did not finish.');}
  }
} finally {
  child.stdin.end();
}
