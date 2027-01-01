import fs from 'node:fs';
const file=process.env.COMMISSION_TARGETS_FILE;
const rows=file?JSON.parse(fs.readFileSync(file,'utf8')).products:[];
export const manualCommissionOverrides=new Map(rows.map(r=>{
 if(!/^\d{10,25}$/.test(String(r.id))||!Number.isInteger(r.bps)||Math.round(r.percent*100)!==r.bps||!['creator','ordinary'].includes(r.scope))throw Error('指定费率格式错误');
 return [String(r.id),r];
}));
if(manualCommissionOverrides.size!==rows.length)throw Error('指定商品重复');
