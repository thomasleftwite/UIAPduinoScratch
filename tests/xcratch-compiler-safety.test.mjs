import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Ext from '../xcratch/uiapduino-scratch.mjs';

function workspace(blocks) {
    return new Ext({targets:[{getName:()=> '試験スプライト',blocks:{_blocks:blocks}}]});
}

function program(count, useAddition = false) {
    const blocks = {
        boot:{opcode:'event_whenflagclicked',next:'s0'},
        constant:{opcode:'math_number',fields:{NUM:{value:'1000000'}}},
        sum:{opcode:'operator_add',inputs:{NUM1:{block:'constant'},NUM2:{block:'constant'}}},
    };
    for (let i=0;i<count;i++) {
        blocks['s'+i] = {
            opcode:'data_setvariableto',
            fields:{VARIABLE:{value:'x'}},
            inputs:{VALUE:{block:useAddition?'sum':'constant'}},
            next:i+1<count?'s'+(i+1):null,
        };
    }
    return blocks;
}

function boundary(over = false) {
    const blocks = program(312, true);
    blocks.s311.next = 'tail';
    blocks.tail = over
        ? {opcode:'uiapduino_digitalWrite',inputs:{VALUE:{block:'constant'}}}
        : {opcode:'data_setvariableto',fields:{VARIABLE:{value:'x'}},inputs:{VALUE:{block:'constant'}}};
    return blocks;
}

test('575 serial blocks compile through the last block', () => {
    const blocks=program(575);
    blocks.tailValue={opcode:'math_number',fields:{NUM:{value:'2000000'}}};
    blocks.s574.inputs.VALUE.block='tailValue';
    const result=workspace(blocks).compileWorkspace();
    assert.equal(result.rawSize,4058);
    assert.equal(result.binary.length,4096);
    assert.deepEqual([...result.binary.slice(result.rawSize-8,result.rawSize)],[0x14,0x80,0x84,0x1e,0,0x31,0,1]);
});

test('4,096 bytes is allowed and 4,097 bytes stops before choosing a device', async () => {
    assert.equal(workspace(boundary()).compileWorkspace().rawSize,4096);
    const ext=workspace(boundary(true));
    let calls=0;
    navigator.hid={requestDevice(){calls++; throw new Error('unexpected chooser');}};
    await ext.flashRunning();
    assert.match(ext.flashStatus(),/書込中止.*4097 B.*4096 B.*試験スプライト.*boot/);
    assert.doesNotMatch(ext.flashStatus(),/変換完了|照合一致|最初から書き込みます/);
    assert.equal(calls,0);
});

test('the 4 KB limit covers all scripts together', () => {
    const blocks=program(312,true);
    blocks.second={opcode:'event_whenflagclicked',next:'tail'};
    blocks.tail={opcode:'uiapduino_digitalWrite',inputs:{VALUE:{block:'constant'}}};
    assert.throws(()=>workspace(blocks).compileWorkspace(),/容量超過/);
});

for (const [label, blocks, expected] of [
    ['next cycle', {a:{opcode:'uiapduino_waitMs',next:'b'},b:{opcode:'uiapduino_waitMs',next:'a'}}, /循環.*試験スプライト.*\[a\]/],
    ['substack cycle', {a:{opcode:'control_repeat',inputs:{SUBSTACK:{block:'a'}}}}, /循環.*control_repeat/],
    ['reporter cycle', {a:{opcode:'uiapduino_waitMs',inputs:{MS:{block:'b'}}},b:{opcode:'operator_add',inputs:{NUM1:{block:'b'}}}}, /循環.*operator_add/],
    ['missing next', {a:{opcode:'uiapduino_waitMs',next:'missing'}}, /接続先.*uiapduino_waitMs.*missing/],
    ['missing input', {a:{opcode:'uiapduino_waitMs',inputs:{MS:{block:'missing'}}}}, /入力先.*uiapduino_waitMs.*missing/],
    ['unknown statement', {a:{opcode:'unknown_statement'}}, /対応していない処理.*unknown_statement/],
    ['unknown reporter', {a:{opcode:'uiapduino_waitMs',inputs:{MS:{block:'b'}}},b:{opcode:'unknown_reporter'}}, /対応していない値.*unknown_reporter/],
]){
    test(label+' stops before opening USB', async () => {
        const ext=workspace({boot:{opcode:'event_whenflagclicked',next:'a'},...blocks});
        let calls=0;
        navigator.hid={requestDevice(){calls++; throw new Error('unexpected chooser');}};
        await ext.flashRunning();
        assert.match(ext.flashStatus(),expected);
        assert.equal(calls,0);
    });
}

test('the served extension and the generator have the same compiler and upload handling', () => {
    const mjs=readFileSync('xcratch/uiapduino-scratch.mjs','utf8').replaceAll('\r','');
    const ts=readFileSync('lib/xcratch/extension-generator.ts','utf8').replaceAll('\r','');
    for (const name of ['export function transpileScratchBlocks(', '    compileWorkspace() {']) {
        const pattern=name.startsWith('export')
            ? /export function transpileScratchBlocks\([\s\S]*?\n\}/
            : /    compileWorkspace\(\) \{[\s\S]*?(?=\n    flashRunning\(\))/;
        const part=mjs.match(pattern)?.[0];
        assert.ok(part && ts.includes(part),name);
    }
});

test('64 pages are sent and verified with separate compilation and transfer status', async () => {
    const extensionSource=readFileSync('xcratch/uiapduino-scratch.mjs','utf8');
    const release=extensionSource.includes('SPI_REQUIRED')?18:15;
    const ext=workspace(boundary());
    const binary=ext.compileWorkspace().binary;
    const flash=new Uint8Array(4096);
    const status=[];
    const sequence=[];
    const setStatus=ext._setStatus.bind(ext);
    ext._setStatus=(msg,error)=>{status.push(msg);setStatus(msg,error);};
    const crc = (b) => {
        let n=0xffff;
        for (let i=0;i<70;i++) {
            n^=b[i]<<8;
            for(let j=0;j<8;j++) n=((n<<1)^((n&0x8000)?0x1021:0))&0xffff;
        }
        return n;
    };
    let response;
    navigator.hid={async requestDevice(){
        return [{
            vendorId:0x1209,productId:0xd004,productName:release===18?'UIAPduino UAPS HID R18':'UIAPduino UAPS R15',
            collections:[{usagePage:0xff00}],async open(){},async close(){},
            async sendFeatureReport(id,req){
                assert.equal(id,0);
                assert.equal(new DataView(req.buffer).getUint16(70,true),crc(req));
                const [, , op, , page]=req;
                sequence.push([op,page]);
                response=new Uint8Array(72);
                response.set(req.slice(0,5));
                response[2]|=128;
                if(op===1) response.set([1,release,1,64,0,48,0,8,0,16,64,release===18?243:15],6);
                if(op===2) assert.equal(page,64);
                if(op===3) flash.set(req.subarray(6,70),page*64);
                if(op===4) response.set(flash.subarray(page*64,(page+1)*64),6);
                new DataView(response.buffer).setUint16(70,crc(response),true);
            },
            async receiveFeatureReport(){return new DataView(response.buffer);}
        }];
    }};
    await ext.flashRunning();
    assert.match(status[0],/^変換完了 4096 \/ 4096 B。機器を選択/);
    assert.match(ext.flashStatus(),/^変換完了 4096 \/ 4096 B。通常WebHID 4096 B 照合一致・VM開始応答あり$/);
    assert.deepEqual(flash,binary);
    assert.deepEqual(sequence.map(([op])=>op),[1,2,...Array(64).fill(3),...Array(64).fill(4),5]);
});
