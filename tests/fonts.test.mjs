import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {readFileSync,readdirSync} from 'node:fs';
import {brotliDecompressSync} from 'node:zlib';
import assert from 'node:assert/strict';

// Check actual Unicode glyph mappings without a network, installed fonts or a
// browser. Our WOFF2 files use Unicode cmap formats 4 (BMP) and 12 (groups).
function cmap(file) {
  // WOFF2 directory. cmap is always untransformed. No outline decoding needed.
  const b=readFileSync(file);
  assert.equal(b.toString('ascii',0,4),'wOF2');
  let i=48,total=0,offset,length;
  function read128(){let val=0;while(b[i]&128)val=val*128+(b[i++]&127);return val*128+b[i++];}
  for(let j=0;j<b.readUInt16BE(12);j++){
    let flag=b[i++],idx=flag&63,ver=flag>>6;
    if(idx===63)i+=4;
    const len=read128();
    if(idx===0) {offset=total;length=len;}
    const transformed=idx===10||idx===11?ver===0:ver!==0;
    total+=transformed?read128():len;
  }
  const raw=brotliDecompressSync(b.subarray(i,i+b.readUInt32BE(20)));
  assert.equal(total,raw.length);
  assert.ok(length,'missing cmap: '+file);
  const map=raw.subarray(offset,offset+length);
  const u16=p=>map.readUInt16BE(p),u32=p=>map.readUInt32BE(p);
  const glyphs=new Set(),seen=new Set();
  for(let j=0;j<u16(2);j++){
    const platform=u16(4+8*j),encoding=u16(6+8*j);
    if(platform!==0 && !(platform===3 && [1,10].includes(encoding)))continue;
    const sub=u32(8+8*j);
    if(seen.has(sub))continue;seen.add(sub);
    if(u16(sub)===12){
      for(let g=0;g<u32(sub+12);g++){
        const p=sub+16+g*12;
        for(let c=u32(p);c<=u32(p+4);c++)if(u32(p+8)+c-u32(p))glyphs.add(String.fromCodePoint(c));
      }
    }
    if(u16(sub)===4){
      const width=u16(sub+6);
      for(let k=0;k<width;k+=2){
        const end=sub+14+k,start=end+width+2,delta=start+width,range=delta+width;
        for(let c=u16(start);c<=u16(end);c++){
          const offset=u16(range);
          const id=offset?u16(range+offset+2*(c-u16(start))):c;
          if((!offset||id) && ((id+u16(delta))&65535))glyphs.add(String.fromCodePoint(c));
        }
      }
    }
  }
  return glyphs;
}

const read=file=>readFileSync(file,'utf8');
const sources=(dir,ext)=>readdirSync(dir).filter(f=>f.endsWith(ext)).map(f=>read(dir+'/'+f)).join('');
const han=text=>new Set(text.match(/\p{Script=Han}/gu));
const bank=han(read('banks/bundle.js'));
const ui=han(read('index.html')+sources('js','.js')+sources('templates','.json')+sources('server','.mjs')+
  read('tools/preview-browser.js')+read('tools/preview.mjs'));
const directory=han(sources('server/data','.json'));
const chinese={
  song:'Noto Serif SC', kai:'LXGW WenKai', hei:'Noto Sans SC', brush:'Ma Shan Zheng',
  ledger:'Noto Serif SC', didone:'Ma Shan Zheng', renaissance:'LXGW WenKai', grotesque:'Noto Sans SC'
};

test('each plan covers quiz, UI and registration text with local WOFF2 faces',t=>{
  const fonts=new Map();
  for(const [,name,file] of read('css/fonts.css').matchAll(/font-family:\s*'([^']+)';\s*src: url\(\.\.\/vendor\/typography\/([\w-]+)\.woff2\)/g)){
    assert.match(read('vendor/typography/LICENSE-'+file+'.txt'),/OPEN FONT LICENSE/);
    fonts.set(name,cmap('vendor/typography/'+file+'.woff2'));
  }
  const window={};
  runInNewContext(read('js/fonts.js'),{window});
  const plans=Object.values(window.QL.fonts.PLANS).flat();
  assert.equal(plans.length,Object.keys(chinese).length);
  const required=new Set([...bank,...ui,...directory,...'，。‘’“”《》！？：（）【】、·…—']);
  t.diagnostic(`${fonts.size} fonts, distinct Han characters: banks ${bank.size}, UI and templates ${ui.size}, directory ${directory.size}`);
  for(const plan of plans){
    for(const role of ['display','body','mono']){
      const faces=[...plan[role].matchAll(/'([^']+)'/g)].map(m=>m[1]);
      // The stacks may end in system fonts. Ignore those when checking
      // coverage, but never let them mask a missing primary face.
      assert.ok(fonts.has(faces[0]),faces[0]+' is not bundled');
      const primary=fonts.get(faces[0]);
      const cjk=faces.find(name=>fonts.get(name)?.has('题'));
      assert.equal(cjk,chinese[plan.id],plan.id+' '+role);
      for(const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789')
        assert(primary.has(c),faces[0]+' missing '+c);
      for(const c of '题库作答错题集统计历史记录配色字体投稿个人主页备份与设置帮助')
        assert(fonts.get(cjk).has(c),cjk+' missing '+c);
      const missing=[...required].filter(c=>!faces.some(name=>fonts.get(name)?.has(c)));
      assert.equal(missing.join(''),'',plan.id+' '+role+' missing '+missing.join(''));
    }
  }
});

test('palette scope and UI styles cannot reset font stacks',()=>{
  const css=sources('css','.css').replace(/@font-face\s*\{[^}]*\}/g,'').replace(/\/\*[\s\S]*?\*\//g,'');
  for(const [,selector,body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
    if(/--(?:body|display|mono)\s*:/.test(body))assert.equal(selector.trim(),':root');
    if(body.includes('var(--mono)'))assert.equal(selector.trim(),'code, pre, #backupText');
    for(const [,value] of body.matchAll(/\bfont(?:-family)?:\s*([^;}]+)/g))
      assert.match(value,/^(?:inherit|.*var\(--(?:body|display|mono)\))$/,selector);
  }
  assert.doesNotMatch(read('index.html')+sources('js','.js'),/fonts\.(googleapis|gstatic)\.com/);
  for(const [,face] of read('js/palettes.js').matchAll(/font-family:([^\\"]+)/g))
    assert.match(face,/^var\(--(?:display|body)\)$/);
});
