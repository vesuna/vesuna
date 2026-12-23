import {writeFileSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {connect} from '../../src/ledger/node-db.ts';
import {createWorkspace,createJob,getStatement} from '../../src/ledger/ledger.ts';
import {runOperation} from '../../src/runner.ts';
import {ProviderTimeout} from '../../src/adapters/provider.ts';
assert(process.env.REPLICATE_API_TOKEN);
assert(!existsSync('job.sqlite'),'Existing run; do not submit again');
const {db}=connect('job.sqlite');
const actor={workspaceId:'vesuna-live-proof',actorId:'owner'};
await createWorkspace(db,{id:actor.workspaceId,name:'Vesuna live verification',members:[{actorId:'owner',role:'owner'}]},new Date());
const tool='report-cover', price=3000n;
const job=await createJob(db,actor,{mode:'live',clientRef:'client-report-cover',currency:'USD',limitMicros:price,approvedProviders:['replicate'],allowedTools:[tool],dataClass:'public'},new Date());
const root='https://api.replicate.com/v1',model='black-forest-labs/flux-schnell';
const headers={Authorization:'Bearer '+process.env.REPLICATE_API_TOKEN};
const save=(name,obj)=>writeFileSync(name,JSON.stringify(obj,(_,v)=>typeof v==='bigint'?String(v):v,2)+'\n');
let sends=0;
const adapter={name:'replicate',async dispatch(req){
 assert.equal(++sends,1); assert.equal(req.maxMicros,price);
 const res=await fetch(root+'/models/'+model+'/predictions',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({input:{prompt:'A single copper lighthouse on black paper, etched linework, calm sea, no text.',num_outputs:1,output_format:'webp'}})});
 if(!res.ok)throw Error('Provider HTTP '+res.status);
 let p=await res.json(); const id=p.id; assert(/^[a-z0-9]+$/.test(id));save('submission.json',{id,jobId:job.id,operationId:req.operationId});
 for(let i=0;i<90;i++){await new Promise(r=>setTimeout(r,1500));const g=await fetch(root+'/predictions/'+id,{headers});if(!g.ok)continue;p=await g.json();if(['failed','succeeded','canceled'].includes(p.status))break}
 save('provider.json',{id,model:p.model,status:p.status,created_at:p.created_at,completed_at:p.completed_at,metrics:p.metrics,output:p.output,provider_record:root+'/predictions/'+id,unit_price_source:'https://replicate.com/'+model,invoice_reconciled:false});
 if(p.status!=='succeeded'||p.output?.length!==1)throw new ProviderTimeout('replicate');
 return {kind:'charged',providerRequestId:id,chargedMicros:price}
}};
for(const key of ['one-cover','second-cover']){const result=await runOperation(db,actor,job.id,{clientKey:key,label:key,provider:'replicate',tool,currency:'USD',maxMicros:price,quoteExpiresAt:new Date(Date.now()+120000)},adapter);console.log(key,result.outcome,result.reason);assert.equal(result.outcome,key==='one-cover'?'settled':'denied')}
save('statement.json',await getStatement(db,actor,job.id));await db.end();
