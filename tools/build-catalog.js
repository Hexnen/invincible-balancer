// run from the module root: node tools/build-catalog.js   Builds data/catalog.json, data/book/*.md and data/coverage.md from data/raw/*.json (raw dump of invincible-core packs).
// data/catalog.json is committed: ids, names, levels, automations, effect changes, category, coverage only - never descriptions or other book prose.
// data/raw/ and data/book/ are local, gitignored, and must stay out of git (book text).
const fs=require('fs');
const R=n=>require('../data/raw/'+n+'.json');
const txt=h=>String(h||'').replace(/<\/(p|li|h\d|tr|div)>/gi,'\n').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/@UUID\[[^\]]*\]\{([^}]*)\}/g,'$1').replace(/[ \t]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{2,}/g,'\n').trim();
fs.mkdirSync('data/book',{recursive:true});
// book pages
const J=R('core-book'); const jr={},pg=[];
J.forEach(([k,v])=>{ if(k.startsWith('!journal!')) jr[v._id]=v.name; else if(k.startsWith('!journal.pages!')) pg.push([k.split('!')[2].split('.')[0],v]); });
const chap={nxvb0S0nTpAkqrBP:'ch3',uGzAZuMcLWF9J1v0:'ch4',Rbx4P6GQT5EoFNUG:'ch2',zC8jNET9TAJE0aRs:'ch6',SAbQgNV0jxDcZaC7:'ch7',jEQ68YpA0zwpTFmu:'appx-crisis'};
const pagesBy={};
for(const [jid,p] of pg){ const c=chap[jid]; if(!c) continue; (pagesBy[c]??=[]).push(p); }
for(const c in pagesBy){ pagesBy[c].sort((a,b)=>a.sort-b.sort); fs.writeFileSync(`data/book/${c}.md`, pagesBy[c].map(p=>`## ${p.name}\n${txt(p.text?.content)}`).join('\n\n')); }
const catPages=Object.fromEntries((pagesBy.ch3||[]).filter(p=>/Powers$/.test(p.name)&&p.name!=='Powers').map(p=>[p.name.replace(' Powers',''),txt(p.text?.content)]));
// items
const out={powers:[],talents:[],drawbacks:[],boosts:[],limits:[],powerSources:[]};
const load=(pack,key)=>{const d=R(pack); const eff={}; d.forEach(([k,v])=>{if(k.startsWith('!items.effects!')){const id=k.split('!')[2].split('.')[0];(eff[id]??=[]).push(v)}});
 return d.filter(([k])=>k.startsWith('!items!')).map(([k,v])=>{const s=v.system||{}; const autos=Object.values(s.automations||{}).map(a=>{const o={...a}; delete o._id; delete o.open; delete o.description; return o});
  const changes=(eff[v._id]||[]).flatMap(e=>(e.system?.changes||[]).map(c=>({key:c.key,type:c.type,value:c.value,disabled:!!e.disabled,transfer:e.transfer!==false,effect:e.name})));
  return {id:v._id,name:v.name,level:s.level||null,automations:autos,changes}; /* NO description: book text must never enter the repo (copyright); it stays in the installed invincible-core packs */});};
out.powers=load('powers'); out.talents=load('talents'); out.drawbacks=load('drawbacks'); out.boosts=load('boosts'); out.limits=load('limits'); out.powerSources=load('power-sources');
// power category
const norm=x=>x.toLowerCase().replace(/\(s\)/,'').trim();
for(const p of out.powers){ p.category=null; for(const [c,t] of Object.entries(catPages)) if(t.split('\n').some(l=>norm(l)===norm(p.name))){p.category=c;break;} }
// coverage classification
const cls=i=>{const a=i.automations.map(x=>x.type); const hasNum=a.includes('rollAttack')||i.changes.length>0; const hasAny=a.length>0;
 return hasNum?'numeric':hasAny?'automation-only':'prose';};
for(const k of Object.keys(out)) for(const i of out[k]) i.coverage=cls(i);
fs.writeFileSync('data/catalog.json',JSON.stringify(out,null,1));
const sum=k=>{const c={};out[k].forEach(i=>c[i.coverage]=(c[i.coverage]||0)+1);return c};
let md='# Catalog coverage (auto-generated; "modelled" column is filled by the engine phase)\n\nnumeric = has rollAttack automation or active-effect changes (machine readable); automation-only = other automation types; prose = text only (needs a hand-written effect model).\n\n| Kind | Items | numeric | automation-only | prose |\n|---|---|---|---|---|\n';
for(const k of Object.keys(out)){const c=sum(k);md+=`| ${k} | ${out[k].length} | ${c.numeric||0} | ${c['automation-only']||0} | ${c.prose||0} |\n`}
md+='\n## Powers by category (from ch.3 pages)\n'; const bc={}; out.powers.forEach(p=>(bc[p.category||'UNKNOWN']??=[]).push(p.name+(p.level?` [${p.level}]`:'')));
for(const c in bc) md+=`- **${c}** (${bc[c].length}): ${bc[c].join(', ')}\n`;
md+='\n## Prose-only items (need hand-written models)\n'; for(const k of ['powers','talents','drawbacks','boosts','limits']) md+=`- **${k}**: ${out[k].filter(i=>i.coverage==='prose').map(i=>i.name).join(', ')}\n`;
fs.writeFileSync('data/coverage.md',md); console.log(md.slice(0,3500)); console.log(Object.fromEntries(Object.entries(pagesBy).map(([c,p])=>[c,p.length])));
