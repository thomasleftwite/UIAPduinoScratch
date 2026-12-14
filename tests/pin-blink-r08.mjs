import Ext from '../xcratch/uiapduino-scratch.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const b={h:{id:'h',opcode:'event_whenflagclicked',topLevel:true,next:'f'},f:{id:'f',opcode:'control_forever',inputs:{SUBSTACK:{block:'s0'}}}};
let last=null,seq=0;
function emit(op,args){
 const id='s'+seq++,inputs={};
 if(last)b[last].next=id;
 b[id]={id,opcode:'uiapduino_'+op,inputs,parent:last??'f'};last=id;
 for(const [key,value] of Object.entries(args)){
 const n=id+key;b[n]={id:n,opcode:'math_number',fields:{NUM:{value:String(value)}},parent:id,shadow:true};inputs[key]={block:n,shadow:n};
 }
}
b.h.next='s0';
for(let i=0;i<4;i++){emit('digitalToggle',{PIN:2});emit('waitMs',{MS:500})}
b.s0.parent='h';
b.s7.next='f';b.f.inputs.SUBSTACK.block='s8';last='f';
const variable={VARIABLE:{value:'i'}};
function repeat(n,body){
 emit('repeat',{TIMES:n});const id=last;b[id].opcode='control_repeat';b[id].inputs.SUBSTACK={block:'s'+seq};
 body();delete b[id].next;last=id;
}

// Each half-cycle refreshes all three strips five times.
for(const on of [true,false]){
 emit('digitalToggle',{PIN:2});
 if(!on)emit('neoClear',{});
 repeat(5,()=>{
  for(const [PIN,c] of [[8,'R'],[9,'G'],[10,'B']]){
   if(on){
    emit('set',{VALUE:0});b[last].opcode='data_setvariableto';b[last].fields=variable;
    repeat(12,()=>{
     emit('neoSetRgb',{INDEX:0,R:0,G:0,B:0,[c]:12});
     const idx=b[last+'INDEX'];idx.opcode='data_variable';idx.fields=variable;
     emit('change',{VALUE:1});b[last].opcode='data_changevariableby';b[last].fields=variable;
    });
   }
   emit('neoShow',{PIN,COUNT:12});
   emit('waitMs',{MS:PIN===10?96:2});
  }
 });
}
delete b.f.next;
const x=new Ext({targets:[{blocks:{_blocks:b}}]}).compileWorkspace();
const a=Buffer.from(x.binary);
assert.deepEqual(x.warnings,[]);
let crc=65535;for(const v of a.subarray(10,x.rawSize)){crc^=v<<8;for(let i=0;i<8;i++)crc=((crc<<1)^((crc&32768)?0x1021:0))&65535;}
assert.equal(crc,a.readUInt16LE(8));assert.equal(a.readUInt16LE(6),x.rawSize);

assert.equal(a.length,256);
let pc=a.readUInt16LE(14),s=[],v=0,buf=[],t=0,n=0,k=0,sets=0,loops=0;
for(let step=0;step<10000&&loops<2;step++){
 const op=a[pc++];
 if(op===16||op===17)s.push(op-16);
 else if(op===18)s.push(a.readInt8(pc++));
 else if(op===19){s.push(a.readInt16LE(pc));pc+=2}
 else if(op===0x30){assert.equal(a[pc++],0);s.push(v)}
 else if(op===0x31||op===0x32){assert.equal(a[pc++],0);v=(op===0x31?0:v)+s.pop()}
 else if(op===0x23){assert.ok(s.at(-1)>0);pc+=2}
 else if(op===0x24){let rel=a.readInt16LE(pc);pc+=2;if(--s[s.length-1]>0)pc+=rel;else s.pop()}
 else if(op===0x26){pc+=2+a.readInt16LE(pc);assert.equal(pc,60);assert.equal(s.length,0);loops++}
 else if(op===0x67){const [i,r,g,b]=s.splice(-4);assert.equal(i,sets++%12);buf[i]=[g,r,b]}
 else if(op===0x69)buf=Array.from({length:12},()=>[0,0,0]);
 else if(op===0x68){
  assert.deepEqual(s.splice(-2),[8+n%3,12]);
  assert.equal(t,2000+100*Math.floor(n/3)+2*(n%3));
  assert.equal(buf.length,12);
  for(const px of buf)assert.deepEqual(px,n%30<15?[[0,12,0],[12,0,0],[0,0,12]][n%3]:[0,0,0]);
  n++;
 }
 else if(op===0x63){assert.equal(s.pop(),2);assert.equal(t,k*500);k++}
 else if(op===3)t+=s.pop();
 else throw Error(op)
}
assert.deepEqual([loops,n,k,t,sets],[2,60,8,4000,360]);
const sha = crypto.createHash('sha256').update(a).digest('hex');
assert.equal(sha, '2a6b37928f09274c100bf3cb455733c1f31ab4facd82a84c8e80fb84f2c705f6');
console.log({loops, frames:n, raw:x.rawSize, bytes:a.length, crc:crc.toString(16), sha});
