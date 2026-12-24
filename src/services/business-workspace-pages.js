import mongoose from 'mongoose';
import crypto from 'node:crypto';
import { AppError } from '../core/errors.js';
import { BusinessBudget, BusinessInvoice, BusinessMember, FinancialDocument, Order, ProcurementRequest, ProcurementRun, ProcurementTemplate, Product, ProductVariant, PurchaseOrder, QuoteRequest, Store } from '../models/index.js';
import { assertBusinessReadAccess,businessAccess,businessActor,businessCapabilitiesFor } from './business-access.js';
import { businessDocumentAccess,businessDocumentHistory } from './business-documents.js';
import { cursorScope,cursorSort,pageResult } from './pagination.js';
import { publicEligibilityStages } from './storefront.js';

const publicRow=(row,actorId)=>{const {_id,__v,organizationId,ownerUserId,requesterUserId,issuedByUserId,createdByUserId,approvedByUserId,storeId,quoteRequestId,procurementRequestId,budgetId,orderId,purchaseOrderId,...fields}=row;return{...fields,version:Number(__v||0),...(actorId?{requestedByCurrentUser:String(requesterUserId)===String(actorId),createdByCurrentUser:String(createdByUserId)===String(actorId)}:{})};};
const text=(value,max=100)=>typeof value==='string'?value.trim().slice(0,max):'';
async function businessPageMetrics(context,kind){
  const base={organizationId:context.org._id},count=(Model,scope={})=>Model.countDocuments({...base,...scope});
  let cards;
  if(kind==='orders')cards=[['Purchase orders',count(PurchaseOrder),'Company purchase orders'],['Awaiting approval',count(ProcurementRequest,{status:'submitted'}),'Waiting for a colleague to decide'],['In fulfilment',count(PurchaseOrder,{status:mongoose.trusted({$in:['accepted','processing']})}),'Accepted supplier orders'],['Fulfilled',count(PurchaseOrder,{status:'fulfilled'}),'Delivered']];
  else if(kind==='quotes')cards=[['Awaiting offer',count(QuoteRequest,{status:mongoose.trusted({$in:['requested','negotiating']})}),'Supplier conversations'],['Current offers',count(QuoteRequest,{status:'responded',validUntil:mongoose.trusted({$gt:new Date()})}),'Available for buyer review'],['Accepted quotations',count(QuoteRequest,{status:'accepted'}),'Purchase orders issued'],['Closed quotations',count(QuoteRequest,{status:mongoose.trusted({$in:['rejected','expired']})}),'Rejected or expired']];
  else if(kind==='templates')cards=[['Active templates',count(ProcurementTemplate,{active:true}),'Available purchasing lists'],['Scheduled templates',count(ProcurementTemplate,{active:true,recurrence:mongoose.trusted({$in:['weekly','monthly']})}),'Create approval requests'],['Completed runs',count(ProcurementRun,{status:'completed'}),'Requests created from schedule'],['Paused after error',count(ProcurementTemplate,{active:false,lastFailureAt:mongoose.trusted({$type:'date'})}),'Review before resuming']];
  else if(kind==='settings')cards=[['Active members',count(BusinessMember,{status:'active',acceptedAt:mongoose.trusted({$type:'date'})}),'People in your company'],['Invitations',count(BusinessMember,{status:'invited'}),'Waiting for a reply'],['Active budgets',count(BusinessBudget,{active:true,periodStart:mongoose.trusted({$lte:new Date()}),periodEnd:mongoose.trusted({$gt:new Date()})}),'Within the current period'],['Credit requests',Promise.resolve(context.org.creditRequestedAt&&(!context.org.creditReviewedAt||context.org.creditReviewedAt<context.org.creditRequestedAt)?1:0),'Waiting for approval']];
  else if(kind==='invoices'){
    const [rows]=await BusinessInvoice.aggregate([{$match:{...base,country:context.org.country,currency:context.org.currency}},{$group:{_id:null,paid:{$sum:'$paidMinor'},outstanding:{$sum:{$cond:[{$in:['$status',['awaiting_payment','credit_pending_delivery','open','overdue']]},{$subtract:['$totalMinor','$paidMinor']},0]}}}}]);
    return[{label:'Awaiting payment',value:await count(BusinessInvoice,{status:'awaiting_payment'}),detail:'Items kept for you until you pay'},{label:'Open credit invoices',value:await count(BusinessInvoice,{status:mongoose.trusted({$in:['open','overdue']})}),detail:'Delivered invoice credit'},{label:'Outstanding balance',amountMinor:rows?.outstanding||0,detail:'Company invoices'},{label:'Verified payments',amountMinor:rows?.paid||0,detail:'Paid so far'}];
  }else return[];
  return Promise.all(cards.map(async([label,value,detail])=>({label,value:await value,detail})));
}
async function page(Model,base,after,{select='',populate,actorId}={}){let query=Model.find(cursorScope(base,after)).sort(cursorSort()).limit(21);if(select)query=query.select(select);if(populate)query=query.populate(...populate);const[rows,total]=await Promise.all([query.lean(),Model.countDocuments(base)]);const result=pageResult(rows,{limit:20,total});return{items:result.items.map(row=>publicRow(row,actorId)),page:result.page};}
export async function businessCataloguePage(context,{search='',after=''}={}){
  const searchValue=text(search);
  const cursor=cursorScope({},after,{field:'sku',type:'string',direction:1});
  const pipeline=[{$match:{status:'published',countries:context.org.country}},...publicEligibilityStages({code:context.org.country,currency:context.org.currency}),{$lookup:{from:ProductVariant.collection.name,let:{productId:'$_id',storeId:'$storeId'},pipeline:[{$match:{active:true,currency:context.org.currency,priceMinor:{$gt:0},$expr:{$and:[{$eq:['$productId','$$productId']},{$eq:['$storeId','$$storeId']},{$eq:[{$mod:['$priceMinor',1]},0]}]}}}],as:'variant'}},{$unwind:'$variant'},{$project:{_id:'$variant._id',publicId:'$variant.publicId',sku:'$variant.sku',title:'$variant.title',priceMinor:'$variant.priceMinor',currency:'$variant.currency',productPublicId:'$publicId',productTitle:'$title',storePublicId:'$_publicStore.publicId',storeName:'$_publicStore.name'}}];
  if(searchValue)pipeline.push({$match:{$or:['sku','title','productTitle','storeName'].map(field=>({[field]:{$regex:RegExp.escape(searchValue),$options:'i'}}))}});
  pipeline.push({$facet:{count:[{$count:'total'}],rows:[{$match:cursor},{$sort:{sku:1,_id:1}},{$limit:21}]}});
  const[result]=await Product.aggregate(pipeline);const resultPage=pageResult(result?.rows||[],{field:'sku',type:'string',direction:1,limit:20,total:result?.count?.[0]?.total||0});
  return{items:resultPage.items.map(row=>publicRow(row)),page:resultPage.page,search:searchValue};
}
const itemNames=row=>(row.items[0]?.title||'Items')+(row.items.length>1?` and ${row.items.length-1} more`:'');
/** Buyers know a supplier by its shop name, not its reference. */
async function nameSuppliers(flow){
  const ids=[...new Set([...(flow.records||[]),...(flow.quoteTargets||[])].map(row=>row.storePublicId))];
  const names=new Map((await Store.find({publicId:mongoose.trusted({$in:ids})}).select('publicId name').lean()).map(row=>[row.publicId,row.name]));
  flow.rows.forEach((row,index)=>{row.cells[1]=names.get(flow.records[index].storePublicId)||'Supplier';});
  for(const row of flow.records)row.supplierName=names.get(row.storePublicId)||'Supplier';
  for(const target of flow.quoteTargets||[])target.supplierName=names.get(target.storePublicId)||'Supplier';
}
export async function loadBusinessPage(request,kind){
  for(const value of Object.values(request.query||{}))if(typeof value!=='string')throw new AppError('Provide one value for each Business filter.',422,'BUSINESS_FILTER_INVALID');
  const context=await businessAccess(request,{allowEmpty:true});
  if(!context.org)return{kind,needsSetup:true,invitations:await businessInvitations(request),organization:null,organizations:[],can:{},metrics:[],records:[],rows:[],columns:[],page:{},filters:{}};
  const {org,member}=context,query=request.query||{},base={organizationId:org._id};
  const caps=businessCapabilitiesFor(member),can=capability=>caps.includes('*')||caps.includes(capability);
  const status=text(query.status,40),after=text(query.after,512),search=text(query.search);
  const flow={kind,currency:org.currency,country:org.country,timeZone:context.market.timeZone,organization:publicRow(org.toObject()),organizations:context.organizations.map(row=>({publicId:row.publicId,companyName:row.companyName})),membership:{role:member.role,version:member.__v||0},capabilities:caps,can:{members:can('members'),budgets:can('budgets'),buy:can('buy'),approve:can('approve'),quotes:can('quotes'),po:can('po'),templates:can('templates')},filters:{status,after,search,...Object.fromEntries(['requestsAfter','budgetsAfter','catalogueAfter','catalogueSearch','runsAfter','documentsAfter','financialAfter'].map(key=>[key,text(query[key],key==='catalogueSearch'?100:512)]))},idempotencyKey:crypto.randomUUID(),metrics:[],rows:[],records:[],columns:[],page:{total:0,count:0,hasMore:false,next:''}};
  if(kind==='overview'){
    const[requestCount,pendingApproval,openQuote,invoiceRows,recent]=await Promise.all([ProcurementRequest.countDocuments(base),ProcurementRequest.countDocuments({...base,status:'submitted'}),QuoteRequest.countDocuments({...base,status:mongoose.trusted({$in:['requested','negotiating','responded']})}),BusinessInvoice.aggregate([{$match:base},{$group:{_id:null,total:{$sum:'$totalMinor'},paid:{$sum:'$paidMinor'},outstanding:{$sum:{$cond:[{$in:['$status',['awaiting_payment','credit_pending_delivery','open','overdue']]},{$subtract:['$totalMinor','$paidMinor']},0]}},count:{$sum:1}}}]),page(PurchaseOrder,base,after)]);
    flow.metrics=[{label:'Purchase requests',value:requestCount,detail:`${pendingApproval} awaiting independent approval`},{label:'Open quotations',value:openQuote,detail:'Supplier offers and negotiations'},{label:'Outstanding invoices',amountMinor:invoiceRows[0]?.outstanding||0,detail:'Company invoice balance'},{label:'Paid invoices',amountMinor:invoiceRows[0]?.paid||0,detail:'Verified payments'}];flow.records=recent.items;flow.page=recent.page;flow.columns=['Purchase order','Supplier','Amount','Status'];flow.rows=recent.items.map(row=>({id:row.publicId,cells:[row.poNumber,row.storePublicId,{amountMinor:row.totalMinor},row.status],href:'/business/orders#'+row.publicId}));
  }else if(kind==='orders'){
    const validStatuses=['','issued','payment_pending','processing','fulfilled','rejected','cancelled','expired'];if(!validStatuses.includes(status))throw new AppError('Choose a valid purchase-order status.',422,'BUSINESS_FILTER_INVALID');
    const[orders,requests,catalogue,budgets]=await Promise.all([page(PurchaseOrder,{...base,...(status?{status}:{}),...(search?{poNumber:mongoose.trusted({$regex:RegExp.escape(search),$options:'i'})}:{})},after),page(ProcurementRequest,base,text(query.requestsAfter,512),{actorId:context.actor._id}),can('buy')?businessCataloguePage(context,{search:text(query.catalogueSearch),after:text(query.catalogueAfter,512)}):null,page(BusinessBudget,{...base,active:true},text(query.budgetsAfter,512))]);
    Object.assign(flow,{records:orders.items,page:orders.page,requests:requests.items,requestPage:requests.page,catalogue,budgets:budgets.items,columns:['Purchase order','Supplier','Amount','Status'],rows:orders.items.map(row=>({id:row.publicId,cells:[row.poNumber,row.storePublicId,{amountMinor:row.totalMinor},row.status],href:'#'+row.publicId})),statuses:validStatuses});
    await nameSuppliers(flow);
  }else if(kind==='quotes'){
    const[quotes,requests]=await Promise.all([page(QuoteRequest,base,after),page(ProcurementRequest,{...base,status:mongoose.trusted({$in:['approved','partially_ordered']}),closedAt:null},text(query.requestsAfter,512))]);
    flow.quoteTargets=[];
    for(const row of requests.items){const suppliers=[...new Set(row.items.map(item=>item.storePublicId))];for(const storePublicId of suppliers)flow.quoteTargets.push({requestPublicId:row.publicId,requestTitle:row.title,requestVersion:row.version,storePublicId});}
    Object.assign(flow,{records:quotes.items,page:quotes.page,columns:['Quotation','Supplier','Offer','Status'],rows:quotes.items.map(row=>({id:row.publicId,cells:[itemNames(row),row.storePublicId,{amountMinor:row.offeredTotalMinor},row.status],href:'#'+row.publicId})),requestPage:requests.page});
    await nameSuppliers(flow);
  }else if(kind==='invoices'){
    const[invoices,documents]=await Promise.all([page(BusinessInvoice,base,after),businessDocumentHistory(org._id,{businessAfter:text(query.documentsAfter,512),financialAfter:text(query.financialAfter,512),limit:20})]);
    Object.assign(flow,{records:invoices.items,page:invoices.page,documents:{business:documents.business.map(row=>publicRow(row)),financial:documents.financial.map(row=>publicRow(row)),pages:documents.pages},columns:['Invoice','Terms','Outstanding','Status'],rows:invoices.items.map(row=>({id:row.publicId,cells:[row.invoiceNumber,row.paymentTerms,{amountMinor:Math.max(0,row.totalMinor-row.paidMinor)},row.status],href:'#'+row.publicId})),exportHref:'/business/statement.csv'});
  }else if(kind==='templates'){
    const[templates,runs,catalogue,budgets]=await Promise.all([page(ProcurementTemplate,base,after,{actorId:context.actor._id}),page(ProcurementRun,base,text(query.runsAfter,512)),can('templates')?businessCataloguePage(context,{search:text(query.catalogueSearch),after:text(query.catalogueAfter,512)}):null,page(BusinessBudget,{...base,active:true},text(query.budgetsAfter,512))]);
    Object.assign(flow,{records:templates.items,page:templates.page,runs:runs.items,runPage:runs.page,catalogue,budgets:budgets.items,columns:['Template','Items','Recurrence','State'],rows:templates.items.map(row=>({id:row.publicId,cells:[row.name,row.items.length,row.recurrence,row.active?'active':'paused'],href:'#'+row.publicId}))});
  }else if(kind==='settings'){
    const[budgets,members]=await Promise.all([page(BusinessBudget,base,text(query.budgetsAfter,512)),can('members')?page(BusinessMember,base,after,{populate:['userId','name email publicId']}):{items:[],page:flow.page}]);
    flow.members=members.items.map(row=>({...row,userId:undefined,person:row.userId?{name:row.userId.name,email:row.userId.email,publicId:row.userId.publicId}:null}));flow.page=members.page;flow.budgets=budgets.items;flow.budgetPage=budgets.page;flow.records=flow.members;flow.columns=['Member','Role','Spending limit','Status'];flow.rows=flow.members.map(row=>({id:row.publicId,cells:[row.person?.name||row.person?.email||'Member',row.role,{amountMinor:row.spendingLimitMinor},row.status],href:'#'+row.publicId}));
  }else throw new AppError('Business page not found.',404,'BUSINESS_PAGE_NOT_FOUND');
  const[invitations,metrics]=await Promise.all([businessInvitations(request),kind!=='overview'?businessPageMetrics(context,kind):null]);
  flow.invitations=invitations;if(metrics)flow.metrics=metrics;
  await assertBusinessReadAccess(request,context);return flow;
}
export async function businessInvitations(request){const{actor}=await businessActor(request);const rows=await BusinessMember.find({userId:actor._id,status:'invited'}).sort({createdAt:-1}).limit(50).populate('organizationId','companyName publicId status').lean();return rows.filter(row=>row.organizationId?.status==='active').map(row=>({publicId:row.publicId,role:row.role,companyName:row.organizationId.companyName,version:row.__v||0}));}
export async function businessFinancialDocument(request,id){const context=await businessAccess(request);const document=await FinancialDocument.findOne({publicId:id,country:context.org.country,currency:context.org.currency}).lean();const order=document&&await Order.findOne({_id:document.orderId,businessOrganizationId:context.org._id,businessInvoiceId:mongoose.trusted({$exists:true})}).select('_id').lean();if(!document||!order)throw new AppError('Business financial document not found.',404,'BUSINESS_DOCUMENT_NOT_FOUND');await assertBusinessReadAccess(request,context);return document;}
export { businessDocumentAccess };
