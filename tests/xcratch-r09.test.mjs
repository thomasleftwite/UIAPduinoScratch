import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ext from '../xcratch/uiapduino-scratch.mjs';

const extensionSource = readFileSync('xcratch/uiapduino-scratch.mjs', 'utf8');
const {flashBootHid, flashRunningHid} = await import('data:text/javascript;base64,' +
    Buffer.from(extensionSource + '\nexport {flashBootHid, flashRunningHid};').toString('base64'));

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

function fakeHid(fault, firmware=false, length=12288) {
    const base = firmware?0x08000000:0x08003000;
    const flash = new Uint8Array(firmware?length:4096);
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
                else if(!firmware && addr===0x08000800) f.writeUInt32LE(0x42f0106f,60);
                else {
                    assert.ok(addr>=base && addr<base+flash.length);
                    f.set(flash.slice(addr-base,addr-base+64),60);
                    if(fault==='corrupt' && (firmware?addr===base && this.writes.includes(0):this.writes.length===2)) f[60]^=1;
                }
            } else if(f[4]===0x23){
                if(addr===0x40022024 && val===0xcdef89ab)locked=false;
                if(addr===0x40022014)page=val;
                if(addr===0x40022010 && val===0x20040){
                    assert.ok(!locked && page>=base && page<=base+flash.length-64 && page%64===0);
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

for (const [code, label] of [[0x81,'ブートローダー待機要求'],[0x13,'書込 0x8002fc0'],[0x37,'照合一致・起動要求']]) {
    test('stage for rejected HID send: '+label, async () => {
        const dev=fakeHid(undefined,true);
        const binary=new Uint8Array(12288).fill(42);
        const send=dev.sendFeatureReport.bind(dev);
        dev.sendFeatureReport=async(id,data)=>{
            if(data[3]===code)throw new DOMException('Failed to write the feature report.', 'NotAllowedError');
            return send(id,data);
        };
        navigator.hid={requestDevice:async()=>[dev]};
        await assert.rejects(flashBootHid(binary,()=>{},12288),error=>
            error.message.includes(label) && error.message.includes('Failed to write the feature report'));
        assert.equal(dev.boots,0);
        assert.equal(dev.writes.length,code===0x37?192:0);
        assert.ok(dev.closed);
    });
}

for(const mode of ['full','strip','corrupt','erase','short','timeout','cancel','wrong']){
    test('WebHID '+mode,async()=>{
        const dev=fakeHid(mode,true);
        const binary=new Uint8Array(12288).fill(42);
        if(mode==='wrong')dev.productId=0xb003;
        navigator.hid={requestDevice:async({filters})=>{
            assert.deepEqual(filters,[{vendorId:0x1209,productId:0xb803}]);
            return mode==='cancel'?[]:[dev];
        }};
        const result=flashBootHid(binary,()=>{},12288);
        if(['full','strip'].includes(mode)){
            assert.match(await result,/照合一致/);
            assert.equal(dev.writes.length,192);
            assert.deepEqual(dev.flash,binary);
            assert.equal(dev.boots,1);
        } else {
            await assert.rejects(result);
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

// R11 application protocol. Reject failures before VM activation.
function crc(bytes) {
    let n=65535;
    for(const v of bytes.subarray(0,70)){
        n^=v<<8;
        for(let i=0;i<8;i++)n=((n<<1)^((n&32768)?4129:0))&65535;
    }
    return n;
}
for(const fault of ['ok','wrongDevice','badCRC','mismatch','vmError','busy','idZero','max','transientReceive','failedReceive','flashStatus5','restartAfterMismatch','restartAfterDisconnect']){
    test('R11 running '+fault,async()=>{
        const ext=make(), pages=new Map(), ops=[];
        if(fault==='max'){
            const blocks={h:{opcode:'event_whenflagclicked',next:'b0'}};
            for(let i=0;i<500;i++){
                blocks['b'+i]={opcode:'uiapduino_neoSetRgb',next:i<499?'b'+(i+1):null,
                    inputs:Object.fromEntries(['R','G','B'].map(key=>[key,{block:'v'}]))};
            }
            blocks.v={opcode:'math_number',fields:{NUM:{value:2}}};
            ext.runtime.targets[0].blocks._blocks=blocks;
        }
        let reply,closed=false,first=true,receiveErrors=0,attempt=0;
        const writtenPages=[];
        const dev={vendorId:0x1209,productId:0xd004,productName:fault==='wrongDevice'?'other':'UIAPduino UAPS R11',
            async open(){attempt++;},async close(){closed=true;},
            async sendFeatureReport(id,frame){
                assert.equal(id,0);
                assert.equal(frame.length,72);
                assert.equal(crc(frame),new DataView(frame.buffer).getUint16(70,true));
                const op=frame[2],p=frame[4];
                ops.push(op);
                if(op===3)writtenPages.push(p);
                reply=Buffer.from(frame);
                reply[2]|=128;
                if(op===3){
                    if(fault==='flashStatus5'){
                        reply[5]=5;
                        reply[6]=4;
                    } else pages.set(p,frame.slice(6,70));
                }
                if(op===4){
                    reply.set(pages.get(p),6);
                    if(fault==='mismatch' || (fault==='restartAfterMismatch' && attempt===1))reply[6]^=1;
                }
                if(fault==='vmError' && op===5)reply[5]=3;
                reply.writeUInt16LE(crc(reply),70);
                if(fault==='badCRC')reply[70]^=1;
            },
            async receiveFeatureReport(id){
                assert.equal(id,0);
                if(fault==='restartAfterDisconnect' && attempt===1 && ops.at(-1)===3)
                    throw new DOMException('Device disconnected', 'NetworkError');
                if((fault==='failedReceive' && ops.at(-1)===3) ||
                    (fault==='transientReceive' && ops.at(-1)===3 && receiveErrors===0)){
                    receiveErrors++;
                    throw new DOMException('Failed to receive the feature report.', 'NotAllowedError');
                }
                if(fault==='busy'&&first){first=false;return new DataView(new ArrayBuffer(72));}
                const data=fault==='idZero'?Buffer.concat([Buffer.alloc(1),reply]):reply;
                return new DataView(data.buffer,data.byteOffset,data.length);
            }};
        navigator.hid={requestDevice:async({filters})=>{
            assert.equal(filters[0].productId,0xd004);
            return [dev];
        }};
        await ext.flashRunning();
        if(fault.startsWith('restartAfter')){
            assert.match(ext.flashStatus(),/書込中止.*最初から書き込みます/);
            assert.equal(attempt,1);
            assert.ok(!ops.includes(5));
            assert.equal(closed,true);
            ops.length=0;
            writtenPages.length=0;
            await ext.flashRunning();
            assert.equal(attempt,2);
            assert.deepEqual(ops,[1,2,3,3,4,4,5]);
            assert.deepEqual(writtenPages,[1,0]);
            assert.match(ext.flashStatus(),/VM開始応答あり/);
            return;
        }
        if(['ok','busy','idZero','max','transientReceive'].includes(fault)){
            assert.match(ext.flashStatus(),/VM開始応答あり/);
            const expected=ext.compileWorkspace().binary;
            assert.equal(pages.size,fault==='max'?64:2);
            assert.equal(ops.at(-1),5);
            assert.deepEqual([...pages.keys()],Array.from({length:pages.size},(_,i)=>pages.size-1-i));
            for(const [p,page] of pages)assert.deepEqual(page,expected.slice(64*p,64*p+64));
        }else{
            assert.match(ext.flashStatus(),/書込中止/);
            if(fault!=='vmError')assert.ok(!ops.includes(5));
            if(fault==='flashStatus5'){
                assert.match(ext.flashStatus(),/書き込み ページ 2.*R11エラー 5.*消去/);
                assert.deepEqual(ops,[1,2,3]);
            }
            if(fault==='failedReceive'){
                assert.match(ext.flashStatus(),/書き込み ページ 2・受信/);
                assert.deepEqual(ops,[1,2,3]);
                assert.equal(receiveErrors,3);
            } else if(fault!=='mismatch' && fault!=='vmError')assert.equal(pages.size,0);
        }
        assert.equal(closed,fault!=='wrongDevice');
    });
}

for(const fault of ['install','alreadyInstalled','corrupt','invalidSize','badHash','r12Install','r13Install','r14Install','r15Install','r16Install','r17Install','r18Install']){
    test('firmware installer '+fault,async()=>{
        const src=readFileSync('xcratch/uiapduino-scratch.mjs','utf8');
        const release='R'+(/^r(\d+)Install$/.exec(fault)?.[1] || '11');
        const path=process.env['UAPS_'+release+'_BIN'];
        const sample=path ? readFileSync(path) : Buffer.alloc(12288,0x42);
        const sha=Buffer.from(await crypto.subtle.digest('SHA-256',sample)).toString('hex');
        if(path)assert.ok(src.includes(sha));
        const fixture=src.replace(new RegExp("const "+release+"_SHA256 = '[a-f0-9]+'"),
            "const "+release+"_SHA256 = '"+sha+"'");
        const {installFirmwareImage}=await import('data:text/javascript;base64,'+Buffer.from(fixture+'\nexport {installFirmwareImage};').toString('base64'));
        const dev=fakeHid(fault,true);
        if(fault==='alreadyInstalled')dev.flash.set(sample);
        let files,button,cancel,note,heading,steps,calls=0;
        navigator.hid={requestDevice:async()=>{calls++;return [dev];}};
        globalThis.document={body:{append(){}},createElement:()=>({
            children:[],
            append(...nodes){
                this.children.push(...nodes);
                if(nodes.length===6)[heading,steps,files,button,cancel,note]=nodes;
            },
            setAttribute(){},showModal(){},remove(){},focus(){}
        })};
        try {
            const result=installFirmwareImage(()=>{});
            assert.equal(heading.textContent,'ファームウェアをフラッシュ');
            assert.match(steps.children[0].textContent,/リセットボタン.*USB.*ボタンを離/);
            assert.equal(steps.children[1].textContent,'ファームウェアファイル UIAPduinoXcratch_R15.bin、またはR18のファイル を選択します。');
            assert.match(steps.children[2].textContent,/フラッシュ.*32V003/);
            assert.equal(button.textContent,'フラッシュ');
            assert.ok(button.disabled);
            const bytes=Uint8Array.from(sample);
            if(fault==='badHash')bytes[0]^=1;
            files.files=[{size:fault==='invalidSize'?64:bytes.length,arrayBuffer:async()=>bytes.buffer}];
            await files.onchange();
            if(['invalidSize','badHash'].includes(fault)){
                assert.ok(button.disabled);
                assert.match(note.textContent,/12 KB|SHA-256/);
                cancel.onclick();
                await assert.rejects(result,/中止/);
                assert.equal(calls,0);
            }else{
                assert.equal(button.disabled,false);
                button.onclick();
                if(fault==='corrupt'){
                    await assert.rejects(result,/照合不一致/);
                    assert.equal(dev.boots,0);
                    assert.match(note.textContent,/照合不一致/);
                }else{
                    assert.match(await result,/12288 B/);
                    assert.match(note.textContent,/12288 B 照合一致/);
                    assert.equal(cancel.textContent,'閉じる');
                    assert.deepEqual(dev.flash,bytes);
                    assert.equal(dev.boots,1);
                    if(fault==='alreadyInstalled')assert.deepEqual(dev.writes,[]);
                    else assert.equal(dev.writes.at(-1),0);
                }
                assert.ok(dev.closed);
            }
        }finally{delete globalThis.document;}
    });
}

test('R11 palette shows the guided installer and normal WebHID transfer',()=>{
    const blocks=Object.fromEntries(make().getInfo().blocks.filter(x=>x.opcode).map(x=>[x.opcode,x]));
    assert.equal(blocks.installFirmware.text,'ファームウェアをフラッシュ');
    assert.equal(blocks.flashRunning.text,'ブロックコードを書込み（WebHID）');
    for(const opcode of ['flashWorkspaceSerial','flashWorkspaceUsb']){
        assert.equal(blocks[opcode].hideFromPalette,true);
        assert.equal(typeof make()[opcode],'function');
    }
});

for (const [size, bytes, invalid] of [[4096,4096,false],[3072,3072,false],
    [3072,3136,false],[3072,64,true]]) {
    test('R12 WebHID layout ' + [size,bytes,invalid].join('/'), async () => {
        const image=new Uint8Array(bytes).fill(71);
        image[5]=1;
        const ops=[];
        let response;
        const device={
            vendorId:0x1209, productId:0xd004, productName:'UIAPduino UAPS R12',
            async open(){this.opened=true;},
            async close(){this.opened=false;},
            async sendFeatureReport(id,frame){
                const op=frame[2], page=frame[4];
                ops.push(op);
                assert.equal(frame[1],12);
                response=new Uint8Array(72);
                response.set(frame.subarray(0,5));
                response[2]|=128;
                const view=new DataView(response.buffer);
                if(op===1){
                    assert.equal(page,1);
                    response.set([1,12,1,64],6);
                    view.setUint32(10,0x08004000-size,true);
                    view.setUint16(14,size,true);
                    response[16]=size/64+(invalid?1:0);
                }
                if(op===2)assert.equal(page,bytes/64);
                if(op===3)assert.deepEqual(frame.slice(6,70),image.slice(page*64,(page+1)*64));
                if(op===4)response.set(image.subarray(page*64,(page+1)*64),6);
                view.setUint16(70,crc(response),true);
            },
            async receiveFeatureReport(){return new DataView(response.buffer);}
        };
        navigator.hid={requestDevice:async()=>[device]};
        const result=flashRunningHid(image,()=>{});
        if(invalid || bytes>size){
            await assert.rejects(result,invalid?/配置情報が不正/:/容量超過.*3136 B.*3072 B/);
            assert.deepEqual(ops,[1]);
        } else {
            assert.match(await result,/照合一致/);
            assert.equal(ops.filter(op=>op===3).length,bytes/64);
            assert.equal(ops.at(-1),5);
        }
        assert.equal(device.opened,false);
    });
}

test('legacy WebHID opcode uses the normal-mode selector',async()=>{
    const ext=make();
    let filter;
    navigator.hid={requestDevice:async({filters})=>{filter=filters[0];return [];}};
    await ext.flashWorkspaceUsb();
    assert.equal(filter.productId,0xd004);
});

test('Buzzer Play menu and compiled note frequencies', () => {
    const ext=make();
    const notes=ext.getInfo().menus.buzzerNote;
    assert.equal(notes.acceptReporters,false);
    assert.equal(notes.items.length,62);
    assert.equal(notes.items[0].value,'_*');
    assert.equal(notes.items.at(-1).value,'C7');
    const blocks=ext.runtime.targets[0].blocks._blocks;
    for(const [note,expected] of [
        ['C2',[0x12,5,0x12,65,0x13,200,0,0x11,0x48,0x66]],
        ['A4',[0x12,5,0x13,184,1,0x13,200,0,0x11,0x48,0x66]],
        ['C7',[0x12,5,0x13,45,8,0x13,200,0,0x11,0x48,0x66]],
        ['_*',[0x13,200,0,0x03]],
    ]){
        blocks.a={id:'a',opcode:'uiapduino_buzzerPlay',inputs:{NOTE:{block:'menu'}}};
        blocks.menu={id:'menu',opcode:'uiapduino_menu_buzzerNote',fields:{buzzerNote:{value:note}}};
        const {binary}=ext.compileWorkspace();
        assert.equal(binary[5],3);
        assert.deepEqual([...binary.slice(32,32+expected.length)],expected);
        // Non-reporter choices are saved directly on the parent block.
        blocks.a.fields={NOTE:{value:note}};
        blocks.menu.fields.buzzerNote.value=note==='_*'?'C7':'_*';
        assert.deepEqual(ext.compileWorkspace().binary,binary);
        delete blocks.a.inputs.NOTE;
        assert.deepEqual(ext.compileWorkspace().binary,binary);
    }
    blocks.a.fields.NOTE.value='Z9';
    assert.throws(()=>ext.compileWorkspace(),/音名/);
});

for (const release of [11,12,13]) {
    test('Play transfer capability R' + release,async()=>{
        const bin=new Uint8Array(64); bin[5]=3;
        const protocol=release===11?11:12;
        const ops=[];
        let response;
        navigator.hid={requestDevice:async()=>[{
            vendorId:0x1209,productId:0xd004,productName:'UIAPduino UAPS R'+release,
            async open(){},async close(){},
            async sendFeatureReport(_,req){
                ops.push(req[2]);
                assert.equal(req[1],protocol);
                response=new Uint8Array(72);
                response.set(req.slice(0,5));response[2]|=128;
                if(req[2]===1 && release!==11)
                    response.set([1,release,1,64,0,48,0,8,0,16,64,release===13?1:0],6);
                if(req[2]===4)response.set(bin,6);
                new DataView(response.buffer).setUint16(70,crc(response),true);
            },
            async receiveFeatureReport(){return new DataView(response.buffer);}
        }]};
        if(release<13){
            await assert.rejects(flashRunningHid(bin,()=>{}),/R13以降/);
            assert.deepEqual(ops,[1]);
        }else{
            assert.match(await flashRunningHid(bin,()=>{}),/照合一致/);
            assert.deepEqual(ops,[1,2,3,4,5]);
        }
    });
}

test('Legacy Servo compiles a pin and angle without palette exposure',()=>{
    const ext=make();
    const blocks=ext.runtime.targets[0].blocks._blocks;
    blocks.a={id:'a',opcode:'uiapduino_servo',inputs:{ANGLE:{block:'angle'}}};
    blocks.angle={id:'angle',opcode:'math_number',fields:{NUM:{value:'180'}}};
    assert.ok(ext.getInfo().blocks.find(block=>block.opcode==='servo').hideFromPalette);
    const {binary}=ext.compileWorkspace();
    assert.equal(binary[5],5);
    assert.deepEqual([...binary.slice(32,38)],[0x12,5,0x13,180,0,0x6e]);
});

test('Servo pulse block emits microseconds for runtime clipping',()=>{
    const ext=make();
    const blocks=ext.runtime.targets[0].blocks._blocks;
    blocks.a={id:'a',opcode:'uiapduino_servoPulse',inputs:{PULSE:{block:'pulse'}}};
    const block=ext.getInfo().blocks.find(block=>block.opcode==='servoPulse');
    assert.equal(block.arguments.PULSE.defaultValue,1500);
    assert.equal(block.hideFromPalette,undefined);
    for(const value of [499,500,1500,2500,2501]){
        blocks.pulse={id:'pulse',opcode:'math_number',fields:{NUM:{value:String(value)}}};
        const {binary}=ext.compileWorkspace();
        assert.equal(binary[5],9);
        assert.deepEqual([...binary.slice(32,38)],[0x12,5,0x13,value&255,value>>8,0x6f]);
    }
});

for (const [release,features,required,success] of [
    [13,1,5,false],[14,1,5,false],[14,3,5,true],
    [14,3,9,false],[14,7,9,true]
]) {
    test('Servo transfer capability R'+release+' mask '+features+' header '+required,async()=>{
        const bin=new Uint8Array(64);bin[5]=required;
        let response; const ops=[];
        navigator.hid={requestDevice:async()=>[{
            vendorId:0x1209,productId:0xd004,productName:'UIAPduino UAPS R'+release,
            async open(){},async close(){},
            async sendFeatureReport(_,req){
                ops.push(req[2]);
                assert.equal(req[1],12);
                response=new Uint8Array(72);
                response.set(req.slice(0,5));response[2]|=128;
                if(req[2]===1)
                    response.set([1,release,1,64,0,48,0,8,0,16,64,features],6);
                if(req[2]===4)response.set(bin,6);
                new DataView(response.buffer).setUint16(70,crc(response),true);
            },
            async receiveFeatureReport(){return new DataView(response.buffer);}
        }]};
        if(success){
            assert.match(await flashRunningHid(bin,()=>{}),/照合一致/);
            assert.deepEqual(ops,[1,2,3,4,5]);
        }else{
            await assert.rejects(flashRunningHid(bin,()=>{}),/R14以降|配置情報が不正|パルス幅指定に対応/);
            assert.deepEqual(ops,[1]);
        }
    });
}

test('HC-SR04 init and distance compile with the R15 requirement',()=>{
    const ext=make();
    const blocks=ext.runtime.targets[0].blocks._blocks;
    blocks.a={id:'a',opcode:'uiapduino_sonarInit',inputs:{},next:'result'};
    blocks.result={id:'result',opcode:'data_setvariableto',fields:{VARIABLE:{value:'distance'}},inputs:{VALUE:{block:'distance'}}};
    blocks.distance={id:'distance',opcode:'uiapduino_sonarCm',inputs:{}};
    const {binary}=ext.compileWorkspace();
    assert.equal(binary[5],17);
    assert.deepEqual([...binary.slice(32,38)],[0x12,7,0x12,8,0x70,0x71]);
});

for(const release of [14,15]){
    test('HC-SR04 feature check R'+release,async()=>{
        const bin=new Uint8Array(64);bin[5]=17;
        const ops=[];
        let response;
        navigator.hid={requestDevice:async()=>[{
            vendorId:0x1209,productId:0xd004,productName:'UIAPduino UAPS R'+release,
            async open(){},async close(){},
            async sendFeatureReport(_,req){
                ops.push(req[2]);
                response=new Uint8Array(72);
                response.set(req.slice(0,5));response[2]|=128;
                if(req[2]===1)
                    response.set([1,release,1,64,0,48,0,8,0,16,64,release===15?15:7],6);
                if(req[2]===4)response.set(bin,6);
                new DataView(response.buffer).setUint16(70,crc(response),true);
            },
            async receiveFeatureReport(){return new DataView(response.buffer);}
        }]};
        if(release===14){
            await assert.rejects(flashRunningHid(bin,()=>{}),/R15以降/);
            assert.deepEqual(ops,[1]);
        }else{
            assert.match(await flashRunningHid(bin,()=>{}),/照合一致/);
            assert.deepEqual(ops,[1,2,3,4,5]);
        }
    });
}

test('Keyboard coexistence block emits one A usage',()=>{
    const ext=make();
    const blocks=ext.runtime.targets[0].blocks._blocks;
    blocks.a={id:'a',opcode:'uiapduino_keyboardTest',inputs:{}};
    const {binary}=ext.compileWorkspace();
    assert.equal(binary[5],33);
    assert.deepEqual([...binary.slice(32,36)],[0x10,0x12,4,0x72]);
});

for(const [name,flags,usage,ok] of [
    ['4 KB',33,0xff00,true], ['Buzzer',3,0xff00,true],
    ['Education sensor',17,0xff00,false],['Servo',9,0xff00,false],
    ['Keyboard collection',33,0x01,false],
]){
    test('R16 selects and uses only vendor WebHID: '+name,async()=>{
        const image=new Uint8Array(name==='4 KB'?4096:64);image[5]=flags;
        const ops=[];
        let response;
        let reads=0,writes=0;
        navigator.hid={requestDevice:async({filters})=>{
            assert.deepEqual(filters,[{vendorId:0x1209,productId:0xd004,usagePage:0xff00}]);
            return [{
                vendorId:0x1209,productId:0xd004,productName:'UIAPduino UAPS HID R16',
                collections:[{usagePage:usage}], async open(){},async close(){},
                async sendFeatureReport(id,req){
                    assert.equal(id,0);
                    ops.push(req[2]);
                    response=new Uint8Array(72);response.set(req.slice(0,5));response[2]|=128;
                    if(req[2]===1)response.set([1,16,1,64,0,48,0,8,0,16,64,17],6);
                    if(req[2]===2){assert.equal(req[6],flags);assert.equal(req[4],image.length/64);}
                    if(req[2]===3)assert.equal(req[4],image.length/64-1-writes++);
                    if(req[2]===4){
                        assert.equal(req[4],reads++);
                        response.set(image.subarray(req[4]*64,(req[4]+1)*64),6);
                    }
                    new DataView(response.buffer).setUint16(70,crc(response),true);
                },
                async receiveFeatureReport(){return new DataView(response.buffer);}
            }];
        }};
        if(ok){
            assert.match(await flashRunningHid(image,()=>{}),/照合一致・VM開始応答あり/);
            assert.equal(writes,image.length/64);
            assert.equal(reads,writes);
            assert.equal(ops.at(-1),5);
        }else{
            await assert.rejects(flashRunningHid(image,()=>{}),/電子工作版|書込用機器/);
            assert.deepEqual(ops,usage===0xff00?[1]:[]);
        }
    });
}

test('Keyboard text, nested modifiers, special keys and release compile',()=>{
    const ext=make();
    const b=ext.runtime.targets[0].blocks._blocks;
    const commands={
        a:{opcode:'uiapduino_keyboardType',inputs:{TEXT:{block:'text'}},next:'ctrl'},
        text:{opcode:'text',fields:{TEXT:{value:'aZ0!?'}}},
        ctrl:{opcode:'uiapduino_keyboardModifier',fields:{MOD:{value:'CTRL'}},inputs:{SUBSTACK:{block:'shift'}},next:'outside'},
        shift:{opcode:'uiapduino_keyboardModifier',fields:{MOD:{value:'Shift'}},inputs:{SUBSTACK:{block:'arrow'}}},
        arrow:{opcode:'uiapduino_keyboardSpecial',fields:{KEY:{value:'右矢印'}}},
        outside:{opcode:'uiapduino_keyboardSpecial',fields:{KEY:{value:'Enter'}},next:'release'},
        release:{opcode:'uiapduino_keyboardRelease'},
    };
    delete b.a;
    for(const [id,block] of Object.entries(commands))b[id]={id,...block};
    const {binary}=ext.compileWorkspace();
    assert.equal(binary[5],65);
    assert.deepEqual([...binary.slice(32,63)],[
        0x10,0x12,0x04,0x72, 0x12,2,0x12,0x1d,0x72,
        0x10,0x12,0x27,0x72, 0x12,2,0x12,0x1e,0x72, 0x12,2,0x12,0x38,0x72,
        0x12,3,0x12,0x4f,0x72, 0x10,0x12,0x28,
    ]);
    assert.deepEqual([...binary.slice(63,67)],[0x72,0x10,0x10,0x72]);
    assert.deepEqual(ext.getInfo().menus.keyboardModifier.items,['CTRL','Shift','Alt','Windows']);
    const special=ext.getInfo().menus.keyboardSpecial.items;
    assert.equal(special.length,29);
    assert.ok(special.includes('PrintScreen') && special.includes('F12'));
    b.text.fields.TEXT.value='日本語';
    assert.throws(()=>ext.compileWorkspace(),/対応していない文字/);
    b.text.fields.TEXT.value='A'.repeat(900);
    assert.throws(()=>ext.compileWorkspace(),/容量超過.*上限 4096 B.*uiapduino_keyboardType/);
    b.text.opcode='data_variable';
    assert.throws(()=>ext.compileWorkspace(),/直接入力/);
});

for(const features of [17,49]){
    test('Keyboard full blocks capability '+features,async()=>{
        const bin=new Uint8Array(64);bin[5]=65;
        const ops=[];
        let response;
        navigator.hid={requestDevice:async()=>[{
            vendorId:0x1209,productId:0xd004,productName:'UIAPduino UAPS HID R16',
            collections:[{usagePage:0xff00}],async open(){},async close(){},
            async sendFeatureReport(_,req){
                ops.push(req[2]);
                response=new Uint8Array(72);
                response.set(req.slice(0,5));response[2]|=128;
                if(req[2]===1)response.set([1,16,1,64,0,48,0,8,0,16,64,features],6);
                if(req[2]===2)assert.equal(req[6],65);
                if(req[2]===4)response.set(bin,6);
                new DataView(response.buffer).setUint16(70,crc(response),true);
            },
            async receiveFeatureReport(){return new DataView(response.buffer);}
        }]};
        if(features===17){
            await assert.rejects(flashRunningHid(bin,()=>{}),/更新版R16/);
            assert.deepEqual(ops,[1]);
        }else{
            assert.match(await flashRunningHid(bin,()=>{}),/照合一致/);
            assert.deepEqual(ops,[1,2,3,4,5]);
        }
    });
}

test('R17 Mouse block compiles relative coordinates and requires R17',()=>{
    const ext=make();
    const blocks=ext.runtime.targets[0].blocks._blocks;
    blocks.a={id:'a',opcode:'uiapduino_mouseMove',inputs:{},next:null};
    const {binary}=ext.compileWorkspace();
    assert.equal(binary[5],129);
    assert.deepEqual([...binary.slice(32,36)],[0x12,40,0x10,0x73]);
});

test('R17 Mouse actions compile with USB button masks and relative operands',()=>{
    const cases=[
        ['mouseClick','Right',[0x10,0x10,0x74,10]],
        ['mouseDoubleClick','Center',[0x10,0x10,0x74,20]],
        ['mouseClickDrag','Left',[0x12,40,0x10,0x74,25]],
        ['mouseScroll',null,[0x11,0x10,0x74,32]],
        ['mouseRelease',null,[0x10,0x10,0x73]],
    ];
    for(const [action,button,expected] of cases){
        const ext=make();
        const blocks=ext.runtime.targets[0].blocks._blocks;
        blocks.a={id:'a',opcode:'uiapduino_'+action,inputs:{},next:null,
            fields:button?{BUTTON:{value:button}}:{}};
        const {binary}=ext.compileWorkspace();
        assert.equal(binary[5],129,action);
        assert.deepEqual([...binary.slice(32,32+expected.length)],expected,action);
    }
});

test('R18 SPI compiles init, Write and Read with a distinct image marker',()=>{
    const ext=make();
    const blocks=ext.runtime.targets[0].blocks._blocks;
    Object.assign(blocks,{
        a:{opcode:'uiapduino_spiInit',next:'w',fields:{MODE:{value:'3'}}},
        w:{opcode:'uiapduino_spiWrite',inputs:{DATA:{block:'n'}},next:'s'},
        n:{opcode:'math_number',fields:{NUM:{value:'165'}}},
        s:{opcode:'data_setvariableto',fields:{VARIABLE:{value:'rx'}},inputs:{VALUE:{block:'r'}}},
        r:{opcode:'uiapduino_spiRead'},
    });
    const {binary,warnings}=ext.compileWorkspace();
    assert.deepEqual(warnings,[]);
    assert.equal(binary[5],17);
    assert.equal(binary[28],1);
    assert.deepEqual([...binary.slice(32,47)],[0x14,0x40,0x42,0x0f,0,0x12,3,0x75,0x13,165,0,0x76,0x77,0x31,0]);
    blocks.a.fields.MODE.value='4';
    assert.throws(()=>ext.compileWorkspace(),/SPIモード/);
    blocks.a.fields.MODE.value='0';
    blocks.s.next='sonar';
    blocks.sonar={opcode:'uiapduino_sonarInit'};
    assert.throws(()=>ext.compileWorkspace(),/同じプログラム/);
});

for(const [release,features,profile] of [
    [16,49,'mouse'],[17,113,'mouse'],[17,241,'mouse'],[18,243,'mouse'],
    [15,15,'sonar'],[18,243,'sonar'],[15,15,'spi'],[17,241,'spi'],[18,241,'spi'],[18,243,'spi'],
]){
    test('4 KB vendor upload R'+release+' features '+features+' '+profile,async()=>{
        const bin=new Uint8Array(4096);
        bin[5]=profile==='mouse'?193:17;
        bin[28]=Number(profile==='spi');
        const ops=[];
        let response,writes=0,reads=0;
        navigator.hid={requestDevice:async({filters})=>{
            assert.equal(filters[0].usagePage,0xff00);
            return [{
                vendorId:0x1209,productId:0xd004,productName:(release>=16?'UIAPduino UAPS HID R':'UIAPduino UAPS R')+release,
                collections:[{usagePage:0xff00}],async open(){},async close(){},
                async sendFeatureReport(id,req){
                    assert.equal(id,0);
                    ops.push(req[2]);
                    response=new Uint8Array(72);response.set(req.slice(0,5));response[2]|=128;
                    if(req[2]===1)response.set([1,release,1,64,0,48,0,8,0,16,64,features],6);
                    if(req[2]===2){
                        assert.equal(req[4],64);
                        assert.equal(req[6],release>=16?bin[5]:0);
                        assert.equal(req[7],release===18?bin[28]:0);
                    }
                    if(req[2]===3)assert.equal(req[4],63-writes++);
                    if(req[2]===4){
                        assert.equal(req[4],reads++);
                        response.set(bin.subarray(req[4]*64,(req[4]+1)*64),6);
                    }
                    new DataView(response.buffer).setUint16(70,crc(response),true);
                },
                async receiveFeatureReport(){return new DataView(response.buffer);}
            }];
        }};
        const expectedError=profile==='spi'&&release<18?/R18が必要/
            :profile==='sonar'&&release>=16?/電子工作版R15/
            :release===18&&features!==243?/配置情報が不正/
            :release===16?/R17以降が必要/
            :features===113?/更新版R17/:null;
        if(expectedError){
            await assert.rejects(flashRunningHid(bin,()=>{}),expectedError);
            assert.deepEqual(ops,[1]);
        }else{
            assert.match(await flashRunningHid(bin,()=>{}),/4096 B 照合一致・VM開始応答あり/);
            assert.equal(writes,64);
            assert.equal(reads,64);
            assert.equal(ops.at(-1),5);
        }
    });
}
