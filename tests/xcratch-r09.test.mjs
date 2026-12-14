import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ext from '../xcratch/uiapduino-scratch.mjs';

function screenshotBlocks() {
    const blocks = {};
    function block(id, opcode, inputs = {}, next = null) {
        const b = {id, opcode, inputs: {}, fields: {}, next};
        blocks[id] = b;
        for (const [key, value] of Object.entries(inputs)) {
            const ref = typeof value === 'string' ? value : id + key;
            if (typeof value === 'number') {
                blocks[ref] = {id:ref, opcode:'math_number', shadow:true, fields:{NUM:{value:String(value)}}};
            }
            b.inputs[key] = {block:ref};
        }
        return b;
    }
    const variable = {value:'i'};
    block('space', 'event_whenkeypressed', {}, 'flash').fields.KEY_OPTION = {value:'space'};
    block('flash', 'uiapduino_flashWorkspaceUsb');
    block('timer', 'uiapduino_whenTimerMs', {MS:1000}, 'show');
    block('show', 'uiapduino_neoShow', {PIN:9, COUNT:12}, 'init');
    block('init', 'data_setvariableto', {VALUE:0}, 'loop').fields.VARIABLE = variable;
    block('loop', 'control_repeat', {TIMES:12, SUBSTACK:'set'});
    block('index', 'data_variable').fields.VARIABLE = variable;
    block('set', 'uiapduino_neoSetRgb', {INDEX:'index', R:255, G:255, B:255}, 'inc');
    block('inc', 'data_changevariableby', {VALUE:1}, 'wait').fields.VARIABLE = variable;
    block('wait', 'uiapduino_waitMs', {MS:50});
    return blocks;
}

test('timer hat reads the Scratch numeric shadow, space key is host-only', () => {
    const blocks = screenshotBlocks();
    const ext = new Ext({targets:[{blocks:{_blocks:blocks}}]});
    const result = ext.compileWorkspace();
    assert.deepEqual(result.warnings, []);
    assert.equal(result.taskCount, 1);
    assert.equal(result.rawSize, 67);
    assert.deepEqual([...result.binary.slice(12,16)], [4,100,32,0]);
    assert.deepEqual([...result.binary.slice(32,37)], [0x12,9,0x12,12,0x68]);
    delete blocks.timer.inputs.MS;
    blocks.timer.fields.MS = {value:'250'};
    assert.equal(ext.compileWorkspace().binary[13], 25);
});

const make = () => new Ext({targets:[{blocks:{_blocks:{
    h:{id:'h',opcode:'event_whenflagclicked',next:'a'},
    ...Object.fromEntries(Array.from({length:14}, (_,i) => [
        i ? 's'+i : 'a', {opcode:'uiapduino_digitalToggle',inputs:{},next:i<13?'s'+(i+1):null}
    ]))
}}}]});

function fakeHid(fault) {
    const base = 0x08003000;
    const flash = new Uint8Array(4096);
    let reply, page, locked = true;
    return {
        vendorId:0x1209, productId:0xb803, flash, boots:0, writes:[], closed:false,
        async open(){this.opened=true;},
        async close(){this.closed=true;},
        async sendFeatureReport(id,data) {
            assert.equal(id,170);
            assert.equal(data.length,127);
            const f = Buffer.from([id,...data]);
            assert.equal(f.readUInt32LE(124),0x1234abcd);
            const addr = f.readUInt32LE(52), val = f.readUInt32LE(60);
            if(f[4]===0x37){this.boots++;return;}
            if(f[4]===0x23 && f[20]===0x94){
                if(addr===0x40022010) f.writeUInt32LE(locked?0x8080:0,60);
                else if(addr===0x08000800) f.writeUInt32LE(0x42f0106f,60);
                else {
                    assert.ok(addr>=base && addr<base+4096);
                    f.set(flash.slice(addr-base,addr-base+64),60);
                    if(fault==='corrupt' && this.writes.length===2) f[60]^=1;
                }
            } else if(f[4]===0x23){
                if(addr===0x40022024 && val===0xcdef89ab)locked=false;
                if(addr===0x40022014)page=val;
                if(addr===0x40022010 && val===0x20040){
                    assert.ok(!locked && page>=base && page<=base+4032 && page%64===0);
                    if(fault!=='erase')flash.fill(255,page-base,page-base+64);
                }
            } else if(f[4]===0x13){
                assert.equal(addr,page);
                flash.set(f.subarray(60,124),addr-base);
                this.writes.push(addr-base);
            } else assert.equal(f[4],0x81);
            f.fill(255,0,4);
            reply=f;
        },
        async receiveFeatureReport(){
            if(fault==='short')return new DataView(new ArrayBuffer(3));
            if(fault==='timeout')return new Promise(()=>{});
            const start=fault==='strip'?1:0;
            return new DataView(reply.buffer,reply.byteOffset+start,128-start);
        }
    };
}

for (const [code, label] of [[0x81,'ブートローダー待機要求'],[0x13,'書込 0x8003040'],[0x37,'照合一致・起動要求']]) {
    test('stage for rejected HID send: '+label, async () => {
        const ext=make(), dev=fakeHid();
        const send=dev.sendFeatureReport.bind(dev);
        dev.sendFeatureReport=async(id,data)=>{
            if(data[3]===code)throw new DOMException('Failed to write the feature report.', 'NotAllowedError');
            return send(id,data);
        };
        navigator.hid={requestDevice:async()=>[dev]};
        await ext.flashWorkspaceUsb();
        assert.ok(ext.flashStatus().includes(label), ext.flashStatus());
        assert.match(ext.flashStatus(),/Failed to write the feature report/);
        assert.equal(dev.boots,0);
        assert.equal(dev.writes.length,code===0x37?2:0);
        assert.ok(dev.closed);
    });
}

for(const mode of ['full','strip','corrupt','erase','short','timeout','cancel','wrong']){
    test('WebHID '+mode,async()=>{
        const ext=make(),dev=fakeHid(mode);
        if(mode==='wrong')dev.productId=0xb003;
        navigator.hid={requestDevice:async({filters})=>{
            assert.deepEqual(filters,[{vendorId:0x1209,productId:0xb803}]);
            return mode==='cancel'?[]:[dev];
        }};
        await ext.flashWorkspaceUsb();
        if(['full','strip'].includes(mode)){
            assert.match(ext.flashStatus(),/照合一致/);
            assert.deepEqual(dev.writes,[64,0]);
            assert.deepEqual(dev.flash.slice(0,128),ext.compileWorkspace().binary);
            assert.equal(dev.boots,1);
        } else {
            assert.match(ext.flashStatus(),/書込中止/);
            assert.equal(dev.boots,0);
            if(mode!=='corrupt')assert.equal(dev.writes.length,0);
        }
        if(dev.opened)assert.ok(dev.closed);
    });
}
test('too many hats and malformed images rejected before selection',async()=>{
    const ext=make();
    let calls=0;
    navigator.hid={requestDevice:async()=>{calls++;return [];}};
    const blocks=ext.runtime.targets[0].blocks._blocks;
    for(let i=1;i<5;i++)blocks['h'+i]={...blocks.h,id:'h'+i};
    await ext.flashWorkspaceUsb();
    assert.match(ext.flashStatus(),/4個/);
    ext.compileWorkspace=()=>({binary:new Uint8Array(4160),warnings:[]});
    await ext.flashWorkspaceUsb();
    assert.equal(calls,0);
});
for(const mode of ['ok','badCRC','noAck','wrongPage','nak']){
    test('Serial '+mode,async()=>{
        const ext=make(),sent=[],queue=[];
        const reader={read:async()=>queue.length?{value:queue.shift()}:new Promise(()=>{}),cancel:async()=>{},releaseLock(){}};
        const writer={releaseLock(){},async write(f){
            const cmd=f[2];sent.push(cmd);
            if(mode==='noAck')return;
            const ack=[170,85,cmd|128,mode==='nak'?3:0,cmd===3?f[3]+(mode==='wrongPage'?1:0):1,0];
            let crc=65535;
            for(const v of ack.slice(2)){
                crc^=v<<8;
                for(let i=0;i<8;i++)crc=((crc<<1)^((crc&32768)?0x1021:0))&65535;
            }
            ack.push((crc&255)^(mode==='badCRC'?1:0),crc>>8);
            queue.push(ack.slice(0,3),ack.slice(3));
        }};
        navigator.serial={requestPort:async()=>({open:async()=>{},close:async()=>{},
            readable:{getReader:()=>reader},writable:{getWriter:()=>writer}})};
        await ext.flashWorkspaceSerial();
        if(mode==='ok'){
            assert.deepEqual(sent,[1,3,3,4]);
            assert.match(ext.flashStatus(),/ACK確認/);
        } else {
            assert.ok(!sent.includes(4));
            assert.match(ext.flashStatus(),/書込中止/);
        }
    });
}
test('CDN and generator use identical R09 workspace transports',()=>{
    const source=readFileSync('xcratch/uiapduino-scratch.mjs','utf8').replaceAll('\r','');
    const tpl=readFileSync('lib/xcratch/extension-generator.ts','utf8').replaceAll('\r','');
    for(const [start,end] of [['// R09.', '/**\n * Extensible Registry'],['    compileWorkspace()','    // Fallback runtime']]){
        const part=source.slice(source.indexOf(start),source.indexOf(end)).trim();
        assert.ok(part.length>500 && tpl.includes(part));
    }
});
