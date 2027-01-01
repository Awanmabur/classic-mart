import { Router } from 'express';
import rateLimit from '../middleware/rate-limit.js';
import { asyncHandler } from '../core/errors.js';
import { verifyDeferredCsrf } from '../middleware/csrf.js';
import { setFlash } from '../middleware/view.js';
import { SUPER_ADMIN_LIVE_ROUTES } from '../dashboard/super-admin-routes.js';
import { superAdminPageGates, renderSuperAdminPage } from '../dashboard/super-admin-page-view.js';
import { loadSuperAdminUserTotals, streamSuperAdminCsv } from '../services/super-admin-pages.js';
import { superAdminAccess, requireSuperAdminStepUp } from '../services/super-admin-access.js';
import {
  superAdminTransaction, decideSuperApproval, requestSuperStaffChange, requestSuperCustomerState,
  requestSuperCountryPolicy, saveSuperSubscriptionPlan, requestSuperPlanPublication,
  decideSuperSubscriptionRequest, actSuperPrivacy, saveSuperCmsRevision, requestSuperCmsPublication,
  cancelSuperCmsSchedule, requestSuperFeatureChange, actSuperSecurityRecord,
} from '../services/super-admin-operations.js';
import { createSuperCategory, enforceSuperSubject, streamMarketReport } from '../services/super-admin-work.js';
import { plainAmounts } from '../core/plain-amounts.js';
import { BusinessOrganization, CountrySetting } from '../models/index.js';
import { createPlatformStaffInvitation, revokePlatformStaffInvitation } from '../services/staff-access.js';
import { reviewBusinessCreditTerms } from '../services/business-operations.js';
import { reconcileSellerSubscriptionCharge } from '../services/seller-subscription-operations.js';

const router=Router();
const mutations=rateLimit({scope:'super-admin-actions:1',windowMs:15*60_000,limit:60,standardHeaders:'draft-8',legacyHeaders:false});
router.use('/super',...superAdminPageGates());
// Forms collect percentages and everyday amounts; services keep basis points and minor units.
const plainField=/(?:Percent|Times|Amount)$/;
async function body(request){
  const {_csrf,...input}=request.body||{};
  if(!Object.keys(input).some(name=>plainField.test(name)))return input;
  const country=request.params.code||input.country||(request.path.includes('/business-credit/')?(await BusinessOrganization.findOne({publicId:request.params.id}).select('country').lean())?.country:'');
  const market=country?await CountrySetting.findOne({code:String(country)}).select('currency').lean():null;
  return plainAmounts(input,market?.currency);
}
const selected=(path,id,tab='')=>path+'?'+new URLSearchParams({...(tab?{tab}:{}),id});
// A change request opens on its own review, where it can be approved.
const approvalAt=path=>(_request,result)=>selected(path,result.publicId,'approvals');
function action(operation,destination,message){return asyncHandler(async(request,response)=>{
  verifyDeferredCsrf(request);
  await requireSuperAdminStepUp(request);
  const result=await operation(request,await body(request));
  if(request.accepts(['html','json'])==='json')return response.json(JSON.parse(JSON.stringify(result,(key,value)=>/(?:Encrypted|Hash|Hashes|Secret)$|^(?:storageKey|exportArtifacts|leaseToken|lockedBy)$/.test(key)?undefined:value)));
  setFlash(request,'success',message);
  return response.redirect(303,typeof destination==='function'?destination(request,result):destination);
});}
router.get('/super',asyncHandler(async(request,response)=>response.redirect(308,'/super/overview'+new URL(request.originalUrl,'http://localhost').search)));
router.get('/super/reports/markets.csv',asyncHandler(streamMarketReport));
router.get('/super/users/summary', asyncHandler(async (request, response) => response.json(await loadSuperAdminUserTotals(request))));
for(const[pageId,path]of Object.entries(SUPER_ADMIN_LIVE_ROUTES)){
  router.get(path,asyncHandler((request,response)=>renderSuperAdminPage(request,response,pageId)));
  router.get(path+'/export.csv',asyncHandler(async(request,response)=>streamSuperAdminCsv(request,response,pageId)));
  router.get('/dashboard/'+pageId,...superAdminPageGates(),asyncHandler(async(request,response)=>response.redirect(308,path+new URL(request.originalUrl,'http://localhost').search)));
}
router.post('/super/approvals/:id/decision',mutations,action((request,input)=>decideSuperApproval(request,request.params.id,input),'/super/settings?tab=approvals','Decision saved.'));
router.post('/super/roles/requests',mutations,action(requestSuperStaffChange,approvalAt('/super/roles'),'Access change requested. Open it below to approve it.'));
router.post('/super/roles/invitations',mutations,action((request,input)=>superAdminTransaction(request,(_context,session)=>createPlatformStaffInvitation(request,{...input,operationalCountries:String(input.operationalCountries||'').split(',').map(value=>value.trim().toUpperCase()).filter(Boolean),warehouseScopes:String(input.warehouseScopes||'').split(',').map(value=>value.trim()).filter(Boolean)},{session}),{country:''}),'/super/roles?tab=invitations','Invitation sent. When they accept, approve their access under Access decisions.'));
router.post('/super/roles/invitations/:id/revoke',mutations,action((request,input)=>revokePlatformStaffInvitation(request,request.params.id,input),'/super/roles?tab=invitations','Pending invitation revoked.'));
router.post('/super/customers/:id/status',mutations,action((request,input)=>requestSuperCustomerState(request,request.params.id,input),approvalAt('/super/settings'),'Account change requested. Open it below to approve it.'));
for(const kind of ['market','reward','club'])router.post('/super/settings/countries/:code/'+kind,mutations,action((request,input)=>requestSuperCountryPolicy(request,request.params.code,input,kind),approvalAt('/super/settings'),'Market change requested. Open it below to approve it.'));
router.post('/super/subscriptions/plans',mutations,action((request,input)=>saveSuperSubscriptionPlan(request,input),(_request,result)=>selected('/super/subscriptions',result.publicId,'plans'),'Seller plan draft saved.'));
router.post('/super/subscriptions/plans/:id',mutations,action((request,input)=>saveSuperSubscriptionPlan(request,input,request.params.id),(_request,result)=>selected('/super/subscriptions',result.publicId,'plans'),'Seller plan draft saved.'));
router.post('/super/subscriptions/plans/:id/publication',mutations,action((request,input)=>requestSuperPlanPublication(request,request.params.id,input),approvalAt('/super/settings'),'Plan change requested. Open it below to approve it.'));
router.post('/super/subscriptions/requests/:id/decision',mutations,action((request,input)=>decideSuperSubscriptionRequest(request,request.params.id,input),'/super/subscriptions?tab=requests','Decision saved. The plan starts once the seller has paid.'));
router.post('/super/subscriptions/charges/:id/reconcile',mutations,action((request,input)=>reconcileSellerSubscriptionCharge(request,request.params.id,input),'/super/subscriptions?tab=charges','Original provider payment reconciled.'));
router.post('/super/settings/privacy/:id/actions',mutations,action((request,input)=>actSuperPrivacy(request,request.params.id,input),request=>selected('/super/settings',request.params.id,'privacy'),'Privacy review recorded.'));
router.post('/super/settings/business-credit/:id/decision',mutations,action(async(request,input)=>{await superAdminAccess(request);return reviewBusinessCreditTerms(request,request.params.id,input);},request=>selected('/super/settings',request.params.id,'business-credit'),'Business credit decision recorded.'));
router.post('/super/settings/cms/revisions',mutations,action(saveSuperCmsRevision,(_request,result)=>selected('/super/settings',result.publicId,'cms'),'Content saved. Ask to publish it when it is ready.'));
router.post('/super/settings/cms/:id/publication',mutations,action((request,input)=>requestSuperCmsPublication(request,request.params.id,input),approvalAt('/super/settings'),'Publishing requested. Open it below to approve it.'));
router.post('/super/settings/cms/:id/cancel-schedule',mutations,action((request,input)=>cancelSuperCmsSchedule(request,request.params.id,input),request=>selected('/super/settings',request.params.id,'cms'),'Content schedule cancelled.'));
router.post('/super/settings/features/requests',mutations,action(requestSuperFeatureChange,approvalAt('/super/settings'),'Feature change requested. Open it below to approve it.'));
router.post('/super/security/:domain/:id/actions',mutations,action((request,input)=>actSuperSecurityRecord(request,request.params.domain,request.params.id,input),request=>selected('/super/security',request.params.id,request.params.domain),'Security record updated with a reason.'));
router.post('/super/categories',mutations,action(createSuperCategory,(_request,result)=>selected('/super/categories',result.publicId),'Category added. Sellers can use it now.'));
for(const [kind,path] of [['store','/super/sellers'],['product','/super/products']])router.post(path+'/:id/status',mutations,action((request,input)=>enforceSuperSubject(request,kind,request.params.id,input),(_request,result)=>selected(path,result.publicId),'Done. The seller has been told, with your reason.'));
export default router;
